import { lazy, Suspense, useCallback, useState } from 'react';
import { Toaster } from 'sonner';
import { clearStoredAuth, getStoredAuth, saveStoredAuth } from './api/client.js';
import LoginScreen from './components/LoginScreen.jsx';
import { useTheme } from './hooks/useTheme.js';

// The dashboard (and recharts) is split into its own chunk so the sign-in screen paints instantly.
const Dashboard = lazy(() => import('./Dashboard.jsx'));

function BootSplash() {
  return (
    <div className="boot" role="status" aria-label="Loading dashboard">
      <span className="boot-bar" />
    </div>
  );
}

export default function App() {
  const { theme, toggle } = useTheme();
  const [auth, setAuth] = useState(() => getStoredAuth());
  const [authError, setAuthError] = useState('');

  const handleUnauthorized = useCallback(() => {
    clearStoredAuth();
    setAuth(null);
    setAuthError('Your session was rejected or has expired. Please sign in again.');
  }, []);

  const handleSignOut = useCallback(() => {
    clearStoredAuth();
    setAuth(null);
    setAuthError('');
  }, []);

  function handleLoginSuccess({ username, token }) {
    saveStoredAuth(username, token);
    setAuthError('');
    setAuth({ username, token });
  }

  return (
    <>
      {auth ? (
        <Suspense fallback={<BootSplash />}>
          <Dashboard
            key={auth.token}
            auth={auth}
            theme={theme}
            onToggleTheme={toggle}
            onSignOut={handleSignOut}
            onUnauthorized={handleUnauthorized}
          />
        </Suspense>
      ) : (
        <LoginScreen onLoginSuccess={handleLoginSuccess} initialError={authError} />
      )}
      <Toaster
        theme={theme}
        position="bottom-right"
        closeButton
        toastOptions={{ className: 'toast', duration: 5000 }}
        offset={16}
        mobileOffset={12}
      />
    </>
  );
}
