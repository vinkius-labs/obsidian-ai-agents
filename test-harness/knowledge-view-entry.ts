/* Mounts the real KnowledgePanelView against injected fakes so the panel suite
 * can drive the list, search, text, retry and delete paths and count what one
 * render draws. Test fixture, not the plugin's own wiring. */
import { KnowledgePanelView } from '../src/views/knowledge';

export function mountKnowledge(
  client: unknown,
  knowledgeSync: unknown,
  isSignedIn: () => boolean,
): KnowledgePanelView {
  return new KnowledgePanelView({} as never, {
    store: {} as never,
    client: client as never,
    knowledgeSync: knowledgeSync as never,
    isSignedIn,
    actions: {} as never,
    openChat: () => {},
    signIn: () => {},
  });
}