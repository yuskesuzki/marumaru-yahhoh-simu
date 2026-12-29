import { Navigate, Route, Routes } from 'react-router-dom';
import { ToastProvider } from './components/Toast';
import { DistrictMapPage } from './pages/DistrictMapPage';
import { ProjectListPage } from './pages/ProjectListPage';
import { WalkMapPage } from './pages/WalkMapPage';

export function App() {
  return (
    <ToastProvider>
      <Routes>
        <Route path="/" element={<ProjectListPage />} />
        <Route path="/projects/:projectId" element={<DistrictMapPage />} />
        <Route path="/projects/:projectId/districts/:districtId" element={<WalkMapPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </ToastProvider>
  );
}
