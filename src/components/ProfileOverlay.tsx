import React, { useState, useEffect, useRef } from 'react';
import { motion } from 'motion/react';
import { X, Shield, Calendar, Music, ListMusic, Loader2, Mail, Camera, Activity, Sparkles } from 'lucide-react';

// En Android (Capacitor) el origen es https://localhost, así que las rutas relativas
// como '/api/users/me' devolverían el index.html de la app en vez de la API.
const API_BASE = "https://aura.basildo.me";
const resolveUrl = (p?: string | null) =>
  !p ? undefined : p.startsWith('/') ? `${API_BASE}${p}` : p;

interface ProfileOverlayProps {
  onClose: () => void;
  token: string | null;
  isNormalizerEnabled: boolean;
  onToggleNormalizer: (val: boolean) => void;
  onOpenAudioSettings?: () => void;
  currentVersion?: string;
  isCheckingUpdate?: boolean;
  updateCheckMessage?: string | null;
  onCheckForUpdates?: () => void;
  onOpenWhatsNew?: () => void;
}

export const ProfileOverlay: React.FC<ProfileOverlayProps> = ({ 
  onClose,
  token,
  isNormalizerEnabled,
  onToggleNormalizer,
  onOpenAudioSettings,
  currentVersion = "1.0.0",
  isCheckingUpdate = false,
  updateCheckMessage = null,
  onCheckForUpdates,
  onOpenWhatsNew
}) => {
  const [profile, setProfile] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [isUploading, setIsUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const fetchProfile = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/users/me`, { headers: { 'Authorization': `Bearer ${token}` } });
      if (!res.ok) throw new Error("Failed to fetch profile");
      const data = await res.json();
      setProfile(data);
    } catch (e) { console.error("Profile load error", e); }
    setLoading(false);
  };

  useEffect(() => { fetchProfile(); }, [token]);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsUploading(true);
    const formData = new FormData();
    formData.append('profile_pic', file);
    try {
      const res = await fetch(`${API_BASE}/api/users/profile-pic`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}` },
        body: formData
      });
      if (res.ok) {
        const data = await res.json();
        let currentUser: Record<string, any> = {};
        try { currentUser = JSON.parse(localStorage.getItem('aura_user') || '{}') || {}; } catch {}
        localStorage.setItem('aura_user', JSON.stringify({ ...currentUser, profile_pic_path: data.profile_pic_path }));
        fetchProfile(); 
      }
    } catch (e) { console.error("Upload failed"); }
    setIsUploading(false);
  };

  return (
    <div className="fixed inset-0 z-[250] flex items-center justify-center bg-black/85 backdrop-blur-md p-2.5 sm:p-6 font-sans">
      <motion.div initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} className="bg-[#0A0A0D] border border-white/12 w-full max-w-lg shadow-2xl relative max-h-[90vh] overflow-y-auto scrollbar-hide">
        <button onClick={onClose} aria-label="Cerrar perfil" className="absolute top-4 right-4 z-10 w-9 h-9 border border-white/15 hover:bg-white/10 flex items-center justify-center text-white/70 hover:text-white transition-colors cursor-pointer"><X size={18}/></button>
        {loading ? (
            <div className="py-20 flex flex-col items-center gap-4"><Loader2 className="animate-spin text-brand-primary" size={32} /><p className="text-[10px] font-bold uppercase tracking-widest text-white/20">Cargando perfil...</p></div>
        ) : (
            <>
                <div className="flex flex-col items-center text-center px-6 pt-10 pb-8 border-b border-white/10">
                    <div className="relative group">
                        <div className="w-24 h-24 bg-gradient-to-br from-brand-primary to-neutral-800 rounded-full flex items-center justify-center mb-5 border border-white/15 overflow-hidden">
                            {profile?.profile_pic_path ? (
                                <img src={resolveUrl(profile.profile_pic_path)} className="w-full h-full object-cover" />
                            ) : (
                                <span className="text-3xl font-black text-black uppercase">{profile?.username?.[0]}</span>
                            )}
                        </div>
                        <button onClick={() => fileInputRef.current?.click()} className="absolute bottom-4 right-0 p-2 bg-white text-black rounded-full shadow-xl hover:scale-110 transition-all">
                            {isUploading ? <Loader2 size={14} className="animate-spin" /> : <Camera size={14} />}
                        </button>
                        <input type="file" ref={fileInputRef} className="hidden" accept="image/*" onChange={handleFileChange} />
                    </div>
                    <h2 className="text-3xl font-bold uppercase tracking-tighter text-white font-serif italic">{profile?.username}</h2>
                    <span className="mt-2 px-2.5 py-1 bg-white/[0.04] text-[10px] font-bold uppercase tracking-widest text-white/50 border border-white/15">{profile?.role}</span>
                </div>

                <div className="p-6 border-b border-white/10">
                    <div className="flex items-center justify-between">
                        <div className="flex items-center gap-3">
                            <Activity className="text-brand-primary" size={18} />
                            <div><p className="text-sm font-bold text-white leading-none">Normalizador</p><p className="text-[9px] font-bold uppercase text-white/20 tracking-wider mt-1">Nivelación automática de volumen</p></div>
                        </div>
                        <button onClick={() => onToggleNormalizer(!isNormalizerEnabled)} className={`w-12 h-6 rounded-full transition-all relative ${isNormalizerEnabled ? 'bg-brand-primary' : 'bg-white/10'}`}>
                            <div className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-all ${isNormalizerEnabled ? 'left-7' : 'left-1'}`} />
                        </button>
                    </div>
                    {onOpenAudioSettings && (
                        <button onClick={onOpenAudioSettings} className="mt-4 w-full py-2.5 border border-white/15 bg-white/[0.03] hover:bg-white/10 text-[10px] font-bold uppercase tracking-widest text-white/70 hover:text-white transition-colors outline-none cursor-pointer">
                            Ajustes de ecualizador y volumen
                        </button>
                    )}
                </div>

                <div className="grid grid-cols-2 divide-x divide-white/10 border-b border-white/10 bg-white/[0.02]">
                    <div className="text-center p-6"><Music size={18} className="mx-auto mb-2 text-brand-primary/80" /><h4 className="text-2xl font-bold tabular-nums text-white">{profile?.stats?.tracks}</h4><p className="text-[9px] font-bold uppercase text-white/40 tracking-widest mt-1">Aportaciones</p></div>
                    <div className="text-center p-6"><ListMusic size={18} className="mx-auto mb-2 text-brand-primary/80" /><h4 className="text-2xl font-bold tabular-nums text-white">{profile?.stats?.playlists}</h4><p className="text-[9px] font-bold uppercase text-white/40 tracking-widest mt-1">Playlists</p></div>
                </div>

                <div className="flex items-center gap-4 px-6 py-4 border-b border-white/10"><Mail size={16} className="text-white/35" /><p className="text-sm font-medium text-white/70 truncate">{profile?.email}</p></div>

                {/* Sección Versión y Actualizaciones */}
                <div className="px-6 py-4 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                        <Sparkles size={16} className="text-brand-primary" />
                        <div>
                            <p className="text-xs font-bold text-white leading-none">Aura Music</p>
                            <p className="text-[10px] text-white/40 mt-1">Versión {currentVersion || '1.0.0'}</p>
                        </div>
                    </div>
                    {onCheckForUpdates && (
                        <button
                            type="button"
                            onClick={onCheckForUpdates}
                            disabled={isCheckingUpdate}
                            className="px-3.5 py-2 border border-white/15 bg-white/[0.04] hover:bg-white/10 text-[10px] font-bold uppercase tracking-wider text-white/75 hover:text-white transition-colors disabled:opacity-50 flex items-center gap-1.5 cursor-pointer"
                        >
                            {isCheckingUpdate ? (
                                <>
                                    <Loader2 size={12} className="animate-spin text-brand-primary" />
                                    <span>Buscando...</span>
                                </>
                            ) : (
                                <span>Buscar actualizaciones</span>
                            )}
                        </button>
                    )}
                </div>
                {updateCheckMessage && (
                    <p className="pb-4 px-6 text-center text-[10px] font-medium text-brand-primary/90 animate-in fade-in">
                        {updateCheckMessage}
                    </p>
                )}
            </>
        )}
      </motion.div>
    </div>
  );
};