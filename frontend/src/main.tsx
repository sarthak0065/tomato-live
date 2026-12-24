import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { WorkspaceProvider } from './workspace';
import './styles.css';
import 'leaflet/dist/leaflet.css';

const root = document.getElementById('root');
if (!root) throw new Error('Missing application root');

createRoot(root).render(
  <StrictMode>
    <WorkspaceProvider><App /></WorkspaceProvider>
  </StrictMode>
);
