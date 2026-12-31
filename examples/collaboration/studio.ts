// Entry point only for the two Linux demo desktops.
import '../../src/main';
import { agentModel } from '../../src/main/ideAgentModel';
import { modelBridge } from './modelBridge';

modelBridge(agentModel.stream).listen(process.env.COLLABORATOR_STUDIO_SOCKET!);
