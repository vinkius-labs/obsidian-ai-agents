/** The bundle entry of the commands smoke suite: the library, the folder path,
 * the name guard, and the vault classes the suites build with, re-exported
 * whole so the tests assert the real module (not a copy). Run:
 * node test-harness/build-bundles.cjs, then node test-harness/commands-smoke.cjs */
export {
  CommandLibrary,
  COMMANDS_FOLDER,
  sanitizeCommandName,
} from '../src/commands';
export { TFile, TFolder, setHostGate, notices } from 'obsidian';