import React, { useState } from 'react';
import { API_BASE } from '../utils/api';

interface AuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (token: string, username: string) => void;
}

const AuthModal: React.FC<AuthModalProps> = ({ isOpen, onClose, onSuccess }) => {
  const [isLogin, setIsLogin] = useState(true);
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    
    const endpoint = isLogin ? `${API_BASE}/api/auth/login` : `${API_BASE}/api/auth/register`;
    const body = isLogin ? { email, password } : { username, email, password };

    try {
      // Note: We use the relative path because the server serves the frontend
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

      const data = await response.json();

      if (response.ok) {
        if (isLogin) {
          onSuccess(data.token, data.username);
          onClose();
        } else {
          setIsLogin(true); // Switch to login after successful register
          alert("¡Cuenta creada! Ya puedes iniciar sesión.");
        }
      } else {
        setError(data.error || "Error de autenticación");
      }
    } catch (err) {
      setError("No se pudo conectar con el servidor");
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
      <div className="w-full max-w-md overflow-hidden border border-white/12 bg-[#0A0A0D] p-7 sm:p-8 shadow-2xl relative">
        <div className="mb-8 text-center">
          <h2 className="text-3xl font-bold tracking-tighter text-white font-mono uppercase">
            {isLogin ? 'Iniciar sesión en Aura' : 'Únete a Aura'}
          </h2>
          <p className="mt-2 text-sm text-gray-400">
            {isLogin ? 'Bienvenido de nuevo.' : 'Crea una cuenta para subir música.'}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {!isLogin && (
            <div>
              <label className="block text-xs font-medium uppercase tracking-widest text-gray-500 mb-1">Usuario</label>
              <input
                type="text"
                required
                className="w-full border border-white/15 bg-white/[0.03] p-3 text-white outline-none focus:border-brand-primary focus:bg-white/[0.06] transition-colors font-mono"
                placeholder="tu_usuario"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
              />
            </div>
          )}
          <div>
            <label className="block text-xs font-medium uppercase tracking-widest text-gray-500 mb-1">Correo electrónico</label>
            <input
              type="email"
              required
              className="w-full border border-white/15 bg-white/[0.03] p-3 text-white outline-none focus:border-brand-primary focus:bg-white/[0.06] transition-colors font-mono"
              placeholder="nombre@ejemplo.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <div>
            <label className="block text-xs font-medium uppercase tracking-widest text-gray-500 mb-1">Contraseña</label>
            <input
              type="password"
              required
              className="w-full border border-white/15 bg-white/[0.03] p-3 text-white outline-none focus:border-brand-primary focus:bg-white/[0.06] transition-colors font-mono"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>

          {error && <p className="text-xs text-red-400 font-mono italic">{error}</p>}

          <button
            type="submit"
            className="w-full bg-white p-3 font-bold text-black hover:bg-white/90 transition-colors cursor-pointer"
          >
            {isLogin ? 'CONTINUAR' : 'CREAR CUENTA'}
          </button>
        </form>

        <div className="mt-6 text-center text-sm">
          <button
            onClick={() => setIsLogin(!isLogin)}
            className="text-gray-400 hover:text-white transition-colors underline decoration-purple-500/50 underline-offset-4"
          >
            {isLogin ? "¿No tienes cuenta? Regístrate" : "¿Ya tienes cuenta? Inicia sesión"}
          </button>
        </div>

        <button 
          onClick={onClose}
          className="absolute top-4 right-4 text-gray-500 hover:text-white transition-colors"
        >
          ✕
        </button>
      </div>
    </div>
  );
};

export default AuthModal;