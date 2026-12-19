import type { AgentSession } from "../../../api/agents";
import { agentSessionPath } from "../../../routes";

type Chat = Pick<AgentSession, "id" | "agentId" | "source" | "status">;

export async function findContinuation(
  page: (cursor?: string) => Promise<{ sessions: Chat[]; nextCursor: string | null }>,
  projectRoot?: string,
) {
  let cursor: string | undefined;
  do {
    const { sessions, nextCursor } = await page(cursor);
    const chat = sessions.find(row => row.source === "console" && row.status !== "closed");
    if (chat) return agentSessionPath(chat.agentId, chat.id, projectRoot);
    cursor = nextCursor ?? undefined;
  } while (cursor);
  return null;
}
