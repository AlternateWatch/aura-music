package com.aura.music;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.net.wifi.WifiManager;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.Log;

import androidx.annotation.Nullable;
import androidx.annotation.OptIn;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import java.io.InputStream;
import java.io.ByteArrayOutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import androidx.media3.common.Player;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.session.CommandButton;
import androidx.media3.session.MediaSession;
import androidx.media3.session.MediaSessionService;
import androidx.media3.session.MediaStyleNotificationHelper;

import com.google.common.collect.ImmutableList;

@OptIn(markerClass = UnstableApi.class)
public class AuraMediaService extends MediaSessionService {

    private static final String CHANNEL_ID =
            "aura_music_playback";

    private static final int NOTIFICATION_ID =
            1001;

    private static AuraMediaService instance;

    private AuraMediaPlayer player;

    private MediaSession mediaSession;

    private final Handler mainHandler =
            new Handler(Looper.getMainLooper());

    private long lastNotificationUpdateMs = 0;

    private static final long NOTIFICATION_UPDATE_INTERVAL_MS =
            1000L;

    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;

    private final ExecutorService imageExecutor = Executors.newSingleThreadExecutor();
    private Bitmap currentArtworkBitmap = null;
    private String currentArtworkUrl = null;

    @Override
    public void onCreate() {
        super.onCreate();

        instance = this;

        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        if (pm != null) {
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "AuraMusic:PlaybackWakeLock");
            wakeLock.setReferenceCounted(false);
            try {
                wakeLock.acquire();
            } catch (Exception ignored) {}
        }
        WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        if (wm != null) {
            wifiLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "AuraMusic:WifiLock");
            wifiLock.setReferenceCounted(false);
            try {
                wifiLock.acquire();
            } catch (Exception ignored) {}
        }

        createNotificationChannel();

        player =
                new AuraMediaPlayer(
                        getMainLooper(),
                        new AuraMediaPlayer.Callback() {

                            @Override
                            public void onPlay() {
                                AuraMediaPlugin.dispatchPlay();

                                updateNotificationImmediately();
                            }

                            @Override
                            public void onPause() {
                                AuraMediaPlugin.dispatchPause();

                                updateNotificationImmediately();
                            }

                            @Override
                            public void onNext() {
                                AuraMediaPlugin.dispatchNext();
                            }

                            @Override
                            public void onPrevious() {
                                AuraMediaPlugin.dispatchPrevious();
                            }

                            @Override
                            public void onSeek(
                                    long positionMs
                            ) {
                                AuraMediaPlugin.dispatchSeek(
                                        positionMs
                                );

                                updateNotificationImmediately();
                            }

                            @Override
                            public void onShuffleChanged(
                                    boolean enabled
                            ) {
                                AuraMediaPlugin.dispatchShuffleChanged(
                                        enabled
                                );

                                updateMediaButtonPreferences();
                            }

                            @Override
                            public void onRepeatChanged(
                                    int repeatMode
                            ) {
                                AuraMediaPlugin.dispatchRepeatChanged(
                                        repeatMode
                                );

                                updateMediaButtonPreferences();
                            }
                        }
                );

        mediaSession =
                new MediaSession.Builder(
                        this,
                        player
                )
                        .setMediaButtonPreferences(
                                buildMediaButtonPreferences()
                        )
                        .build();

        /*
         * El servicio entra en foreground inmediatamente.
         */
        promoteToForeground(buildNotification());
        AuraMediaPlugin.flushPendingState(this);
    }

    private void promoteToForeground(Notification notification) {
        try {
            int serviceType = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                    ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
                    : 0;
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, serviceType);
        } catch (Exception e) {
            Log.w("AuraMediaService", "Fallback startForeground: " + e.getMessage());
            try {
                startForeground(NOTIFICATION_ID, notification);
            } catch (Exception ignored) {}
        }
    }

    @Override
    public int onStartCommand(@Nullable Intent intent, int flags, int startId) {
        super.onStartCommand(intent, flags, startId);
        if (mediaSession != null) {
            promoteToForeground(buildNotification());
        }
        return START_STICKY;
    }

    @Override
    public void onUpdateNotification(MediaSession session, boolean startInForegroundRequired) {
        Notification notification = buildNotification();
        if (startInForegroundRequired || (player != null && player.isPlayingNow())) {
            promoteToForeground(notification);
        } else {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.notify(NOTIFICATION_ID, notification);
            }
        }
    }

    public static AuraMediaService getInstance() {
        return instance;
    }

    private ImmutableList<CommandButton>
    buildMediaButtonPreferences() {

        /*
         * SHUFFLE
         *
         * Cambiamos también el icono según el estado.
         */
        int shuffleIcon =
                player != null
                        && player.isShuffleEnabled()
                        ? CommandButton.ICON_SHUFFLE_ON
                        : CommandButton.ICON_SHUFFLE_OFF;

        Log.d(
                "AuraMedia",
                "Icono shuffle seleccionado: "
                        + shuffleIcon
        );

        CommandButton shuffleButton =
                new CommandButton.Builder(
                        shuffleIcon
                )
                        .setDisplayName(
                                "Aleatorio"
                        )
                        .setPlayerCommand(
                                Player.COMMAND_SET_SHUFFLE_MODE
                        )
                        .build();

        /*
         * REPEAT
         *
         * OFF -> ONE -> ALL -> OFF
         */
        int currentRepeatMode =
                player != null
                        ? player.getCurrentRepeatMode()
                        : Player.REPEAT_MODE_OFF;

        int nextRepeatMode;

        int repeatIcon;

        if (currentRepeatMode ==
                Player.REPEAT_MODE_OFF) {

            nextRepeatMode =
                    Player.REPEAT_MODE_ONE;

            repeatIcon =
                    CommandButton.ICON_REPEAT_OFF;

        } else if (currentRepeatMode ==
                Player.REPEAT_MODE_ONE) {

            nextRepeatMode =
                    Player.REPEAT_MODE_ALL;

            repeatIcon =
                    CommandButton.ICON_REPEAT_ONE;

        } else {

            nextRepeatMode =
                    Player.REPEAT_MODE_OFF;

            repeatIcon =
                    CommandButton.ICON_REPEAT_ALL;
        }

        Log.d(
                "AuraMedia",
                "Icono repeat seleccionado: "
                        + repeatIcon
        );

        CommandButton repeatButton =
                new CommandButton.Builder(
                        repeatIcon
                )
                        .setDisplayName(
                                "Repetir"
                        )
                        .setPlayerCommand(
                                Player.COMMAND_SET_REPEAT_MODE,
                                nextRepeatMode
                        )
                        .build();

        return ImmutableList.of(
                shuffleButton,
                repeatButton
        );
    }

    private void updateMediaButtonPreferences() {

        if (mediaSession == null) {
            return;
        }

        ImmutableList<CommandButton> buttons =
                buildMediaButtonPreferences();

        mediaSession.setMediaButtonPreferences(buttons);

        Log.d(
                "AuraMedia",
                "Preferencias aplicadas: "
                        + buttons.size()
                        + " botones"
        );

        updateNotificationImmediately();
    }

    private void createNotificationChannel() {

        if (Build.VERSION.SDK_INT <
                Build.VERSION_CODES.O) {

            return;
        }

        NotificationManager notificationManager =
                (NotificationManager)
                        getSystemService(
                                Context.NOTIFICATION_SERVICE
                        );

        if (notificationManager == null) {
            return;
        }

        NotificationChannel channel =
                new NotificationChannel(
                        CHANNEL_ID,
                        "Aura Music",
                        NotificationManager.IMPORTANCE_LOW
                );

        channel.setDescription(
                "Controles de reproducción de Aura Music"
        );

        channel.setSound(
                null,
                null
        );

        notificationManager.createNotificationChannel(
                channel
        );
    }

    private Notification buildNotification() {

        String title =
                "Aura Music";

        String artist =
                "";

        String album =
                "";

        long positionMs =
                0L;

        long durationMs =
                0L;

        if (player != null) {

            positionMs =
                    player.getPositionMs();

            durationMs =
                    player.getDurationMs();

            if (player.getCurrentMediaItem() != null) {

                if (player
                        .getCurrentMediaItem()
                        .mediaMetadata
                        .title != null) {

                    title =
                            player
                                    .getCurrentMediaItem()
                                    .mediaMetadata
                                    .title
                                    .toString();
                }

                if (player
                        .getCurrentMediaItem()
                        .mediaMetadata
                        .artist != null) {

                    artist =
                            player
                                    .getCurrentMediaItem()
                                    .mediaMetadata
                                    .artist
                                    .toString();
                }

                if (player
                        .getCurrentMediaItem()
                        .mediaMetadata
                        .albumTitle != null) {

                    album =
                            player
                                    .getCurrentMediaItem()
                                    .mediaMetadata
                                    .albumTitle
                                    .toString();
                }
            }
        }

        String subtitle;

        if (!artist.isEmpty()
                && !album.isEmpty()) {

            subtitle =
                    artist
                            + " - "
                            + album;

        } else if (!artist.isEmpty()) {

            subtitle =
                    artist;

        } else {

            subtitle =
                    album;
        }

        NotificationCompat.Builder builder =
                new NotificationCompat.Builder(
                        this,
                        CHANNEL_ID
                );

        if (currentArtworkBitmap != null) {
            builder.setLargeIcon(currentArtworkBitmap);
        }

        boolean isPlayingNow = player != null && player.isPlayingNow();
        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);
        PendingIntent contentIntent = PendingIntent.getActivity(this, 0, openIntent, piFlags);

        builder
                .setSmallIcon(
                        android.R.drawable.ic_media_play
                )
                .setContentTitle(
                        title
                )
                .setContentText(
                        subtitle
                )
                .setContentIntent(
                        contentIntent
                )
                .setCategory(
                        NotificationCompat.CATEGORY_TRANSPORT
                )
                .setVisibility(
                        NotificationCompat.VISIBILITY_PUBLIC
                )
                .setOngoing(
                        isPlayingNow
                )
                .setOnlyAlertOnce(
                        true
                )
                .setPriority(
                        NotificationCompat.PRIORITY_LOW
                )
                .setStyle(
                        new MediaStyleNotificationHelper.MediaStyle(
                                mediaSession
                        )
                );

        if (Build.VERSION.SDK_INT >=
                Build.VERSION_CODES.S) {

            builder.setForegroundServiceBehavior(
                    NotificationCompat
                            .FOREGROUND_SERVICE_IMMEDIATE
            );
        }

        return builder.build();
    }

    private void updateNotification() {

        long now =
                SystemClock
                        .elapsedRealtime();

        if (now -
                lastNotificationUpdateMs
                < NOTIFICATION_UPDATE_INTERVAL_MS) {

            return;
        }

        lastNotificationUpdateMs =
                now;

        NotificationManager notificationManager =
                (NotificationManager)
                        getSystemService(
                                Context.NOTIFICATION_SERVICE
                        );

        if (notificationManager == null) {
            return;
        }

        notificationManager.notify(
                NOTIFICATION_ID,
                buildNotification()
        );
    }

    private void updateNotificationImmediately() {

        lastNotificationUpdateMs = 0;

        updateNotification();
    }

    public void setShuffleEnabled(boolean enabled) {
        mainHandler.post(() -> {
            if (player == null) {
                return;
            }

            player.setShuffleEnabledFromApp(enabled);

            updateMediaButtonPreferences();
            updateNotificationImmediately();
        });
    }

    public void setRepeatMode(int repeatMode) {
        mainHandler.post(() -> {
            if (player == null) {
                return;
            }

            player.setRepeatModeFromApp(repeatMode);

            updateMediaButtonPreferences();
            updateNotificationImmediately();
        });
    }

    public void setTrack(
            String id,
            String title,
            String artist,
            String album,
            String artworkUrl,
            long durationMs
    ) {
        mainHandler.post(() -> {

            if (player == null) {
                return;
            }

            if (artworkUrl == null || !artworkUrl.equals(currentArtworkUrl)) {
                currentArtworkBitmap = null;
                currentArtworkUrl = artworkUrl;
            }

            player.setMedia(
                    id,
                    title,
                    artist,
                    album,
                    artworkUrl,
                    durationMs
            );

            updateMediaButtonPreferences();

            updateNotificationImmediately();

            // Descargar carátula de forma asíncrona y actualizar inmediatamente la notificación
            if (artworkUrl != null && !artworkUrl.isEmpty()) {
                final String targetUrl = artworkUrl;
                imageExecutor.execute(() -> {
                    Bitmap bmp = null;
                    byte[] artworkBytes = null;
                    try {
                        URL url = new URL(targetUrl);
                        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
                        conn.setConnectTimeout(8000);
                        conn.setReadTimeout(8000);
                        conn.setInstanceFollowRedirects(true);
                        conn.setDoInput(true);
                        conn.connect();
                        if (conn.getResponseCode() == HttpURLConnection.HTTP_OK) {
                            InputStream is = conn.getInputStream();
                            bmp = BitmapFactory.decodeStream(is);
                            is.close();
                            if (bmp != null) {
                                int maxDim = 512;
                                int w = bmp.getWidth();
                                int h = bmp.getHeight();
                                if (w > maxDim || h > maxDim) {
                                    float scale = Math.min((float) maxDim / w, (float) maxDim / h);
                                    Bitmap scaled = Bitmap.createScaledBitmap(bmp, Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)), true);
                                    if (scaled != bmp) {
                                        bmp.recycle();
                                        bmp = scaled;
                                    }
                                }
                                ByteArrayOutputStream baos = new ByteArrayOutputStream();
                                bmp.compress(Bitmap.CompressFormat.JPEG, 85, baos);
                                artworkBytes = baos.toByteArray();
                            }
                        }
                    } catch (Exception e) {
                        Log.w("AuraMediaService", "No se pudo descargar la carátula desde " + targetUrl + ": " + e.getMessage());
                    }

                    if (bmp != null) {
                        final Bitmap finalBmp = bmp;
                        final byte[] finalBytes = artworkBytes;
                        mainHandler.post(() -> {
                            if (targetUrl.equals(currentArtworkUrl)) {
                                currentArtworkBitmap = finalBmp;
                                if (player != null && finalBytes != null) {
                                    player.setArtworkData(finalBytes);
                                }
                                updateNotificationImmediately();
                            }
                        });
                    }
                });
            }
        });
    }

    public void setPlaying(
            boolean playing
    ) {
        mainHandler.post(() -> {

            if (player == null) {
                return;
            }

            player.setPlaying(
                    playing
            );

            // Mantener siempre despierta la CPU y Wi-Fi mientras el servicio de música esté activo,
            // garantizando que las transiciones de canciones en segundo plano nunca se congelen.
            if (wakeLock != null && !wakeLock.isHeld()) {
                try { wakeLock.acquire(); } catch (Exception ignored) {}
            }
            if (wifiLock != null && !wifiLock.isHeld()) {
                try { wifiLock.acquire(); } catch (Exception ignored) {}
            }

            if (playing) {
                promoteToForeground(buildNotification());
            } else {
                updateNotificationImmediately();
            }
        });
    }

    public void setPosition(long positionMs) {
        mainHandler.post(() -> {
            if (player == null) {
                return;
            }

            player.setPosition(positionMs);
        });
    }

    public void setDuration(
            long durationMs
    ) {
        mainHandler.post(() -> {

            if (player == null) {
                return;
            }

            player.setDuration(
                    durationMs
            );
        });
    }

    public void setPlaybackSpeed(
            float speed
    ) {
        mainHandler.post(() -> {
            if (player != null) {
                player.setPlaybackSpeedFromApp(speed);
            }
        });
    }

    @Nullable
    @Override
    public MediaSession onGetSession(
            MediaSession.ControllerInfo controllerInfo
    ) {
        return mediaSession;
    }

    @Override
    public void onTaskRemoved(
            @Nullable Intent rootIntent
    ) {
        if (player != null
                && player.isPlayingNow()) {

            return;
        }

        stopSelf();
    }

    @Override
    public void onDestroy() {

        instance = null;

        mainHandler.removeCallbacksAndMessages(
                null
        );

        if (mediaSession != null) {
            mediaSession.release();
            mediaSession = null;
        }

        if (player != null) {
            player.release();
            player = null;
        }

        if (wakeLock != null && wakeLock.isHeld()) {
            try { wakeLock.release(); } catch (Exception ignored) {}
            wakeLock = null;
        }
        if (wifiLock != null && wifiLock.isHeld()) {
            try { wifiLock.release(); } catch (Exception ignored) {}
            wifiLock = null;
        }

        super.onDestroy();
    }
}