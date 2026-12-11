import { DEFAULT_EXECUTION_BACKEND_PORT, DEFAULT_INSIGHT_PORT } from './shared/localServicePorts';

// Local desktop services can use dedicated ports without changing remote connection defaults.
export const localControllerPort = process.env.AXCOR_STUDIO_CONTROLLER_PORT ?? DEFAULT_EXECUTION_BACKEND_PORT;
export const localControllerUrl = `http://127.0.0.1:${localControllerPort}`;
export const localInsightPort = Number(process.env.AXCOR_STUDIO_INSIGHT_PORT ?? DEFAULT_INSIGHT_PORT);
