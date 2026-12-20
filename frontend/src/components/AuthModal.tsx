import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { LogOut, ShieldCheck, X } from 'lucide-react';
import type { AuthSession, TotpSetupPayload, UserProfile, UserRole } from '@blanket-run/shared';
import { api, setStoredToken } from '../api';
import { useDialogA11y } from './useDialogA11y';
import { useLang } from '../translations';

interface AuthModalProps {
  currentUser: UserProfile | null;
  onAuthenticated: (session: AuthSession) => void;
  onSignedOut: () => void;
  onClose: () => void;
  onToast: (msg: string, tone?: 'ok' | 'warn' | 'err') => void;
}

export function AuthModal({
  currentUser,
  onAuthenticated,
  onSignedOut,
  onClose,
  onToast,
}: AuthModalProps) {
  const { t } = useLang();
  useDialogA11y(true, onClose);

  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<Exclude<UserRole, 'COORDINATOR'>>('VOLUNTEER');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [totpSetup, setTotpSetup] = useState<TotpSetupPayload | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [enrollCode, setEnrollCode] = useState('');

  useEffect(() => {
    if (!totpSetup?.otpAuthUri) {
      setQrDataUrl('');
      return;
    }
    QRCode.toDataURL(totpSetup.otpAuthUri, { width: 180, margin: 1 })
      .then(setQrDataUrl)
      .catch(() => setQrDataUrl(''));
  }, [totpSetup?.otpAuthUri]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const session = await api.login(username, password, totpCode.trim() || undefined);
      setStoredToken(session.token);
      onAuthenticated(session);
      onToast(`Signed in as ${session.user.name} (${session.user.role}).`, 'ok');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign in failed');
    } finally {
      setBusy(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { session, totp } = await api.register({ name, username, password, role });
      setStoredToken(session.token);
      onAuthenticated(session);
      setTotpSetup(totp);
      onToast('Account created — scan QR to enable TOTP MFA.', 'ok');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Registration failed');
    } finally {
      setBusy(false);
    }
  };

  const handleLoadTotpQr = async () => {
    setBusy(true);
    setError(null);
    try {
      const setup = await api.getTotpSetup();
      setTotpSetup(setup);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load TOTP setup');
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyEnroll = async () => {
    setBusy(true);
    setError(null);
    try {
      const session = await api.verifyTotpEnrollment(enrollCode);
      setStoredToken(session.token);
      onAuthenticated(session);
      setTotpSetup(null);
      setEnrollCode('');
      onToast('TOTP authenticator verified & enabled.', 'ok');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid TOTP code');
    } finally {
      setBusy(false);
    }
  };

  const handleSignOut = () => {
    setStoredToken(null);
    onSignedOut();
    onToast('Signed out (read-only view).', 'warn');
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80 backdrop-blur-sm p-3"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="auth-modal-title"
        className="w-full max-w-sm max-h-[92vh] overflow-y-auto rounded-2xl border border-white/10 bg-zinc-900 p-5 shadow-2xl space-y-4"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-emerald-400" />
            <h3 id="auth-modal-title" className="text-base font-semibold text-white">
              {currentUser ? currentUser.name : mode === 'login' ? t('Sign In') : t('Register')}
            </h3>
          </div>
          <button
            onClick={onClose}
            aria-label={t('Close')}
            className="inline-flex min-h-[44px] min-w-[44px] -mr-2 items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-800 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {error && (
          <div role="alert" className="rounded-xl border border-rose-500/40 bg-rose-500/15 px-3 py-2 text-xs text-rose-200">
            {error}
          </div>
        )}

        {/* Signed-in Account / TOTP Setup View */}
        {currentUser ? (
          <div className="space-y-3">
            <div className="rounded-xl border border-white/10 bg-zinc-950/70 p-3 text-xs space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-zinc-400">{currentUser.username || currentUser.id}</span>
                <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                  {currentUser.role}
                </span>
              </div>
              <div className="text-zinc-500">
                {t('TOTP MFA')}: {currentUser.totpEnabled ? t('Enabled') : t('Setup pending')}
              </div>
            </div>

            {totpSetup ? (
              <div className="rounded-xl border border-white/10 bg-zinc-950/70 p-3 space-y-3 text-center">
                <div className="text-xs font-medium text-zinc-200">{t('Authenticator QR')}</div>
                {qrDataUrl && (
                  <img
                    src={qrDataUrl}
                    alt="TOTP authenticator QR code"
                    className="mx-auto h-40 w-40 rounded-xl bg-white p-2"
                  />
                )}
                <div className="font-mono text-[11px] text-amber-300 break-all">
                  {totpSetup.secret}
                </div>
                {!currentUser.totpEnabled && (
                  <div className="flex gap-2">
                    <input
                      value={enrollCode}
                      onChange={(e) => setEnrollCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      inputMode="numeric"
                      placeholder={t('6-digit TOTP')}
                      className="flex-1 rounded-xl border border-white/10 bg-zinc-900 px-3 py-2 text-sm text-white text-center tracking-widest"
                    />
                    <button
                      disabled={busy || enrollCode.length !== 6}
                      onClick={handleVerifyEnroll}
                      className="rounded-xl bg-emerald-500 px-4 py-2 text-xs font-semibold text-zinc-950 disabled:opacity-50"
                    >
                      {t('Verify')}
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <button
                disabled={busy}
                onClick={handleLoadTotpQr}
                className="w-full min-h-[44px] rounded-xl border border-white/10 bg-zinc-800 py-2 text-sm font-medium text-zinc-100 hover:bg-zinc-700"
              >
                {t('Authenticator QR')}
              </button>
            )}

            <button
              onClick={handleSignOut}
              className="w-full flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 py-2 text-sm font-medium text-rose-200 hover:bg-rose-500/20"
            >
              <LogOut className="h-4 w-4" />
              {t('Sign Out')}
            </button>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 rounded-xl bg-zinc-950 p-1 border border-white/10">
              <button
                onClick={() => { setMode('login'); setError(null); }}
                className={`rounded-lg py-1.5 text-xs font-medium ${mode === 'login' ? 'bg-zinc-800 text-white' : 'text-zinc-400'}`}
              >
                {t('Sign In')}
              </button>
              <button
                onClick={() => { setMode('register'); setError(null); }}
                className={`rounded-lg py-1.5 text-xs font-medium ${mode === 'register' ? 'bg-zinc-800 text-white' : 'text-zinc-400'}`}
              >
                {t('Register')}
              </button>
            </div>

            {mode === 'login' ? (
              <form onSubmit={handleLogin} className="space-y-3">
                <input
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder={t('Username')}
                  autoComplete="username"
                  className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2.5 text-sm text-white placeholder:text-zinc-500"
                />
                <input
                  required
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={t('Password')}
                  autoComplete="current-password"
                  className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2.5 text-sm text-white placeholder:text-zinc-500"
                />
                <input
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  placeholder={t('6-digit TOTP')}
                  className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2.5 text-sm text-white tracking-widest placeholder:text-zinc-500 placeholder:tracking-normal"
                />
                <button
                  disabled={busy}
                  type="submit"
                  className="w-full min-h-[44px] rounded-xl bg-amber-500 py-2.5 text-sm font-semibold text-zinc-950 hover:bg-amber-400 disabled:opacity-50"
                >
                  {busy ? '...' : t('Sign In')}
                </button>
              </form>
            ) : (
              <form onSubmit={handleRegister} className="space-y-3">
                <input
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Full name"
                  className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2.5 text-sm text-white placeholder:text-zinc-500"
                />
                <input
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder={t('Username')}
                  className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2.5 text-sm text-white placeholder:text-zinc-500"
                />
                <input
                  required
                  type="password"
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={t('Password')}
                  className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2.5 text-sm text-white placeholder:text-zinc-500"
                />
                <select
                  value={role}
                  onChange={(e) => setRole(e.target.value as Exclude<UserRole, 'COORDINATOR'>)}
                  className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2.5 text-sm text-white"
                >
                  <option value="VOLUNTEER">Volunteer</option>
                  <option value="HUB">Hub Staff</option>
                  <option value="SHELTER">Shelter Manager</option>
                </select>
                <button
                  disabled={busy}
                  type="submit"
                  className="w-full min-h-[44px] rounded-xl bg-amber-500 py-2.5 text-sm font-semibold text-zinc-950 hover:bg-amber-400 disabled:opacity-50"
                >
                  {busy ? '...' : t('Register')}
                </button>
              </form>
            )}
          </>
        )}
      </div>
    </div>
  );
}
