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
          className="bg-[#0A0A0D] border border-white/12 border-t-2 border-t-orange-500 p-8 md:p-12 w-full max-w-2xl shadow-2xl relative overflow-hidden flex flex-col items-center text-center"
        >
          <button onClick={onClose} aria-label="Cerrar" className="absolute top-5 right-5 w-9 h-9 border border-white/15 hover:bg-white/10 flex items-center justify-center text-white/60 hover:text-white transition-colors cursor-pointer">
            <X size={18}/>
          </button>

          <div className="w-16 h-16 bg-orange-500 text-black flex items-center justify-center mb-6">
            <Gamepad2 size={32} />
          </div>

          <h2 className="text-4xl md:text-5xl font-black uppercase tracking-tighter text-white mb-4 font-serif italic text-glow">
            Aura <span className="text-orange-500">Recon</span>
          </h2>
          <p className="text-white/40 text-sm md:text-base font-medium mb-12 max-w-md">
            Pon a prueba tu oído musical. Escucha el fragmento, busca en tu biblioteca e identifica la canción correcta antes de quedarte sin vidas.
          </p>

          <div className="grid grid-cols-1 md:grid-cols-3 border border-white/10 divide-y md:divide-y-0 md:divide-x divide-white/10 bg-white/[0.025] w-full mb-10 text-left">
            <div className="p-5 relative overflow-hidden group">
                <Volume2 size={24} className="text-white/30 mb-4 group-hover:text-orange-400 transition-colors" />
                <h3 className="text-white font-bold text-lg mb-1">1. Escucha</h3>
                <p className="text-white/40 text-[10px] uppercase font-bold tracking-widest">Fragmento de 10 segundos</p>
            </div>
            <div className="p-5 relative overflow-hidden group">
                <Search size={24} className="text-white/30 mb-4 group-hover:text-orange-400 transition-colors" />
                <h3 className="text-white font-bold text-lg mb-1">2. Busca</h3>
                <p className="text-white/40 text-[10px] uppercase font-bold tracking-widest">Encuéntrala en tu biblioteca</p>
            </div>
            <div className="p-5 relative overflow-hidden group">
                <Heart size={24} className="text-white/30 mb-4 group-hover:text-red-500 transition-colors" />
                <h3 className="text-white font-bold text-lg mb-1">3. Sobrevive</h3>
                <p className="text-white/40 text-[10px] uppercase font-bold tracking-widest">Tienes 3 vidas</p>
            </div>
          </div>

          <button 
            onClick={onStart}
            className="w-full bg-orange-500 text-black py-4 font-black uppercase text-sm tracking-[0.2em] hover:bg-orange-400 transition-colors cursor-pointer"
          >
            Empezar partida
          </button>
        </motion.div>
      </motion.div>
    </AnimatePresence>
  );
};