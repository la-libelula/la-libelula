import { Routes, Route, Navigate } from 'react-router-dom';
import Layout from './components/layout/Layout';
import Dashboard from './pages/Dashboard';
import Bookings from './pages/Bookings';
import Expenses from './pages/Expenses';
import Stats from './pages/Stats';
import History from './pages/History';
import Settings from './pages/Settings';
import Alarms from './pages/Alarms';
import Invoicing from './pages/Invoicing';
import Login from './pages/Login';
import ResetPassword from './pages/ResetPassword';
import PrivateRoute from './components/auth/PrivateRoute';

const INVOICING_ENABLED = import.meta.env.VITE_ENABLE_INVOICING === 'true';

function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/reset-password" element={<ResetPassword />} />
      <Route path="/" element={<PrivateRoute><Layout /></PrivateRoute>}>
        <Route index element={<Dashboard />} />
        <Route path="bookings" element={<Bookings />} />
        <Route path="expenses" element={<Expenses />} />
        <Route path="stats" element={<Stats />} />
        <Route path="history" element={<History />} />
        <Route path="alarms" element={<Alarms />} />
        <Route path="settings" element={<Settings />} />
        <Route
          path="invoicing"
          element={INVOICING_ENABLED ? <Invoicing /> : <Navigate to="/" replace />}
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}

export default App;
