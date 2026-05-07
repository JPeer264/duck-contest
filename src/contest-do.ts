interface Entry {
  email: string;
  duckCount: number;
  timestamp: number;
}

const MAX_ATTEMPTS_PER_IP = 5;

function normalizeEmail(email: string): string {
  const [local, domain] = email.toLowerCase().split("@");
  const cleanLocal = local.split("+")[0];
  return `${cleanLocal}@${domain}`;
}

export class ContestDO implements DurableObject {
  private entries: Entry[] = [];
  private ipAttempts: Map<string, number> = new Map();
  private state: DurableObjectState;

  constructor(state: DurableObjectState) {
    this.state = state;
    this.state.blockConcurrencyWhile(async () => {
      this.entries = (await this.state.storage.get<Entry[]>("entries")) || [];
      this.ipAttempts = (await this.state.storage.get<Map<string, number>>("ipAttempts")) || new Map();
    });
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/add" && request.method === "POST") {
      const { email, duckCount, ip } = await request.json<{
        email: string;
        duckCount: number;
        ip: string;
      }>();

      const attempts = this.ipAttempts.get(ip) || 0;
      if (attempts >= MAX_ATTEMPTS_PER_IP) {
        return Response.json({ error: "Too many attempts" }, { status: 429 });
      }

      const normalizedEmail = normalizeEmail(email);
      if (this.entries.some((e) => normalizeEmail(e.email) === normalizedEmail)) {
        return Response.json({ error: "Email already registered" }, { status: 400 });
      }

      this.entries.push({ email, duckCount, timestamp: Date.now() });
      this.ipAttempts.set(ip, attempts + 1);
      await this.state.storage.put("entries", this.entries);
      await this.state.storage.put("ipAttempts", this.ipAttempts);
      return Response.json({ success: true });
    }

    if (url.pathname === "/pick-winners" && request.method === "POST") {
      const { correctCount } = await request.json<{ correctCount: number }>();
      const MAX_WINNERS = 3;
      const winners: Entry[] = [];
      const usedEmails = new Set<string>();

      let offset = 0;
      while (winners.length < MAX_WINNERS && offset <= Math.max(...this.entries.map(e => Math.abs(e.duckCount - correctCount)), 0)) {
        const candidates = this.entries
          .filter(e => Math.abs(e.duckCount - correctCount) === offset && !usedEmails.has(e.email))
          .sort((a, b) => a.timestamp - b.timestamp);

        for (const candidate of candidates) {
          if (winners.length >= MAX_WINNERS) break;
          winners.push(candidate);
          usedEmails.add(candidate.email);
        }
        offset++;
      }

      if (winners.length === 0) {
        return Response.json({ winners: [], message: "No entries" });
      }

      const exactCount = this.entries.filter(e => e.duckCount === correctCount).length;
      return Response.json({
        winners: winners.map(e => e.email),
        totalCorrect: exactCount,
        winnerDetails: winners.map(e => ({ email: e.email, guess: e.duckCount, off: Math.abs(e.duckCount - correctCount) })),
      });
    }

    if (url.pathname === "/clear" && request.method === "POST") {
      this.entries = [];
      this.ipAttempts = new Map();
      await this.state.storage.delete("entries");
      await this.state.storage.delete("ipAttempts");
      return Response.json({ success: true });
    }

    if (url.pathname === "/reset-attempts" && request.method === "POST") {
      this.ipAttempts = new Map();
      await this.state.storage.delete("ipAttempts");
      return Response.json({ success: true });
    }

    if (url.pathname === "/count" && request.method === "GET") {
      return Response.json({ count: this.entries.length });
    }

    return new Response("Not found", { status: 404 });
  }
}
