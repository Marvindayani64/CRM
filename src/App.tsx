import { Routes, Route, Navigate, useLocation } from "react-router";
import { Toaster } from "@/components/ui/sonner";
import { AuthProvider, useAuth } from "@/lib/auth";
import Layout from "@/components/Layout";
import Login from "@/pages/Login";
import Dashboard from "@/pages/Dashboard";
import NewOrders from "@/pages/NewOrders";
import FulfilledOrders from "@/pages/FulfilledOrders";
import HandedOver from "@/pages/HandedOver";
import CancelledOrders from "@/pages/CancelledOrders";
import Manifest from "@/pages/Manifest";
import Stores from "@/pages/Stores";
import Customers from "@/pages/Customers";
import Reports from "@/pages/Reports";
import Users from "@/pages/Users";
import ActivityLogs from "@/pages/ActivityLogs";
import Settings from "@/pages/Settings";
import { Loader2 } from "lucide-react";

function RequireAuth({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) {
    return (
      <div className="flex h-screen items-center justify-center bg-slate-100">
        <Loader2 className="h-8 w-8 animate-spin text-indigo-600" />
      </div>
    );
  }
  if (!user) return <Navigate to="/login" state={{ from: location }} replace />;
  return <>{children}</>;
}

export default function App() {
  return (
    <AuthProvider>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route
          element={
            <RequireAuth>
              <Layout />
            </RequireAuth>
          }
        >
          <Route path="/" element={<Dashboard />} />
          <Route path="/orders/new" element={<NewOrders />} />
          <Route path="/orders/fulfilled" element={<FulfilledOrders />} />
          <Route path="/orders/handed-over" element={<HandedOver />} />
          <Route path="/orders/cancelled" element={<CancelledOrders />} />
          <Route path="/manifest" element={<Manifest />} />
          <Route path="/manifest/:id" element={<Manifest />} />
          <Route path="/stores" element={<Stores />} />
          <Route path="/customers" element={<Customers />} />
          <Route path="/reports" element={<Reports />} />
          <Route path="/users" element={<Users />} />
          <Route path="/activity" element={<ActivityLogs />} />
          <Route path="/settings" element={<Settings />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      <Toaster richColors position="top-right" />
    </AuthProvider>
  );
}
