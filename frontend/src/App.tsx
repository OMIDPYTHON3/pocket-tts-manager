import { Navigate, Route, Routes } from "react-router-dom";
import { Layout, NotFound } from "@/components/Layout";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AppStateProvider } from "@/context/AppState";
import { ToastProvider } from "@/context/Toast";
import Dashboard from "@/pages/Dashboard";
import Studio from "@/pages/Studio";
import Voices from "@/pages/Voices";
import History from "@/pages/History";
import ModelManager from "@/pages/ModelManager";
import Performance from "@/pages/Performance";
import Settings from "@/pages/Settings";

export default function App() {
  return (
    <TooltipProvider delayDuration={250}>
      <AppStateProvider>
        <ToastProvider>
          <Routes>
            <Route element={<Layout />}>
              <Route index element={<Dashboard />} />
              <Route path="/studio" element={<Studio />} />
              <Route path="/voices" element={<Voices />} />
              <Route path="/history" element={<History />} />
              <Route path="/model" element={<ModelManager />} />
              <Route path="/performance" element={<Performance />} />
              <Route path="/settings" element={<Settings />} />
              <Route path="/index.html" element={<Navigate to="/" replace />} />
              <Route path="*" element={<NotFound />} />
            </Route>
          </Routes>
        </ToastProvider>
      </AppStateProvider>
    </TooltipProvider>
  );
}
