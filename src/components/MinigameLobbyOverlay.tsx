import React from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { X, Gamepad2, Volume2, Search, Heart } from 'lucide-react';

interface MinigameLobbyOverlayProps {
  isOpen: boolean;
  onClose: () => void;
  onStart: () => void;
}

export const MinigameLobbyOverlay: React.FC<MinigameLobbyOverlayProps> = ({ isOpen, onClose, onStart }) => {
  if (!isOpen) return null;

  return (
    <AnimatePresence>
      <motion.div 
        initial={{ opacity: 0 }} 
        animate={{ opacity: 1 }} 
        exit={{ opacity: 0 }} 
        className="fixed inset-0 z-[600] flex items-center justify-center bg-black/90 backdrop-blur-2xl px-4 font-sans"
      >
        <div className="absolute inset-0 pointer-events-none opacity-30" style={{ backgroundImage: 'radial-gradient(circle at 50% 0%, #f97316 0%, transparent 70%)' }} />

        <motion.div 
          initial={{ scale: 0.9, y: 20 }} 
          animate={{ scale: 1, y: 0 }} 
          exit={{ scale: 0.9, y: 20 }}
          className="aura-panel rounded-2xl p-8 md:p-12 w-full max-w-2xl relative overflow-hidden flex flex-col items-center text-center"
        >
          <button onClick={onClose} aria-label="Cerrar" className="absolute top-5 right-5 w-9 h-9 rounded-lg aura-key flex items-center justify-center text-white/65 hover:text-white transition-all cursor-pointer">
            <X size={18}/>
          </button>

          <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-orange-400 to-orange-600 text-black shadow-[inset_0_1px_0_rgba(255,255,255,0.45),0_10px_28px_-6px_rgba(249,115,22,0.5)] flex items-center justify-center mb-6">
            <Gamepad2 size={32} />
          </div>

          <h2 className="text-4xl md:text-5xl font-black uppercase tracking-tighter text-white mb-4 font-serif italic text-glow">
            Aura <span className="text-orange-500">Recon</span>
          </h2>
          <p className="text-white/40 text-sm md:text-base font-medium mb-12 max-w-md">
            Pon a prueba tu oído musical. Escucha el fragmento, busca en tu biblioteca e identifica la canción correcta antes de quedarte sin vidas.
          </p>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 w-full mb-10 text-left">
            <div className="p-5 rounded-xl aura-key relative overflow-hidden group">
                <Volume2 size={24} className="text-white/30 mb-4 group-hover:text-orange-400 transition-colors" />
                <h3 className="text-white font-bold text-lg mb-1">1. Escucha</h3>
                <p className="text-white/40 text-[10px] uppercase font-bold tracking-widest">Fragmento de 10 segundos</p>
            </div>
            <div className="p-5 rounded-xl aura-key relative overflow-hidden group">
                <Search size={24} className="text-white/30 mb-4 group-hover:text-orange-400 transition-colors" />
                <h3 className="text-white font-bold text-lg mb-1">2. Busca</h3>
                <p className="text-white/40 text-[10px] uppercase font-bold tracking-widest">Encuéntrala en tu biblioteca</p>
            </div>
            <div className="p-5 rounded-xl aura-key relative overflow-hidden group">
                <Heart size={24} className="text-white/30 mb-4 group-hover:text-red-500 transition-colors" />
                <h3 className="text-white font-bold text-lg mb-1">3. Sobrevive</h3>
                <p className="text-white/40 text-[10px] uppercase font-bold tracking-widest">Tienes 3 vidas</p>
            </div>
          </div>

          <button 
            onClick={onStart}
            className="w-full rounded-xl bg-gradient-to-b from-orange-400 to-orange-500 text-black shadow-[inset_0_1px_0_rgba(255,255,255,0.45),0_10px_24px_-6px_rgba(249,115,22,0.5)] py-4 font-black uppercase text-sm tracking-[0.2em] hover:brightness-105 active:translate-y-[1px] transition-all cursor-pointer"
          >
            Empezar partida
          </button>
        </motion.div>
      </motion.div>
    </AnimatePresence>
  );
};