import { ContestDO } from "./contest-do";

export { ContestDO };

interface Env {
  CONTEST: DurableObjectNamespace;
  EMAIL: { send(options: { from: string; to: string; subject: string; text: string }): Promise<void> };
  ADMIN_SECRET: string;
  ASSETS: Fetcher;
}

const SESSION_COOKIE = "admin_session";

function getContestDO(env: Env) {
  const id = env.CONTEST.idFromName("main");
  return env.CONTEST.get(id);
}

function isAuthed(request: Request, env: Env): boolean {
  const cookie = request.headers.get("Cookie") || "";
  return cookie.includes(`${SESSION_COOKIE}=${env.ADMIN_SECRET}`);
}

function authCookie(env: Env): string {
  return `${SESSION_COOKIE}=${env.ADMIN_SECRET}; Path=/; HttpOnly; SameSite=Strict; Max-Age=86400`;
}

function maskEmail(email: string): string {
  const [local, domain] = email.split("@");
  if (local.length <= 2) return `${local[0]}***@${domain}`;
  return `${local[0]}***${local[local.length - 1]}@${domain}`;
}

async function sendWinnerEmail(env: Env, toEmail: string): Promise<void> {
  await env.EMAIL.send({
    from: "noreply@jpeer.at",
    to: toEmail,
    subject: "You Won the Duck Contest!",
    text: `Congratulations! You correctly guessed the number of ducks in the presentation!

You are one of our lucky winners. Come find me at the Sentry booth and show me the email.

Quack quack!`,
  });
}

async function serveAsset(env: Env, path: string): Promise<Response> {
  const res = await env.ASSETS.fetch(new Request(`http://assets${path}`));
  return new Response(res.body, {
    headers: { "Content-Type": "text/html" },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const stub = getContestDO(env);

    if (path === "/" && request.method === "GET") {
      return serveAsset(env, "/index.html");
    }

    if (path === "/api/enter" && request.method === "POST") {
      const body = await request.json<{ email: string; duckCount: number }>();
      const ip = request.headers.get("CF-Connecting-IP") || "unknown";
      return stub.fetch(
        new Request("http://do/add", {
          method: "POST",
          body: JSON.stringify({ ...body, ip }),
        })
      );
    }

    if (path === "/admin" && request.method === "GET") {
      if (isAuthed(request, env)) {
        return Response.redirect(new URL("/admin/dashboard", url).toString(), 302);
      }
      return serveAsset(env, "/admin-login.html");
    }

    if (path === "/admin" && request.method === "POST") {
      const formData = await request.formData();
      const secret = formData.get("secret");
      if (secret === env.ADMIN_SECRET) {
        return new Response(null, {
          status: 302,
          headers: {
            Location: "/admin/dashboard",
            "Set-Cookie": authCookie(env),
          },
        });
      }
      return new Response("Invalid secret", { status: 401 });
    }

    if (path.startsWith("/admin/") || path.startsWith("/api/admin/")) {
      if (!isAuthed(request, env)) {
        return Response.redirect(new URL("/admin", url).toString(), 302);
      }
    }

    if (path === "/admin/dashboard" && request.method === "GET") {
      return serveAsset(env, "/admin-dashboard.html");
    }

    if (path === "/api/admin/count" && request.method === "GET") {
      return stub.fetch(new Request("http://do/count"));
    }

    if (path === "/api/admin/pick-winners" && request.method === "POST") {
      const { correctCount } = await request.json<{ correctCount: number }>();

      const winnersRes = await stub.fetch(
        new Request("http://do/pick-winners", {
          method: "POST",
          body: JSON.stringify({ correctCount }),
        })
      );
      const { winners, totalCorrect, message } = await winnersRes.json<{
        winners: string[];
        totalCorrect?: number;
        message?: string;
      }>();

      if (message || winners.length === 0) {
        return Response.json({ success: false, message: message || "No winners" });
      }

      const emailResults: { email: string; status: string }[] = [];
      for (const email of winners) {
        try {
          await sendWinnerEmail(env, email);
          emailResults.push({ email: maskEmail(email), status: "sent" });
        } catch (err) {
          emailResults.push({ email: maskEmail(email), status: `failed: ${err}` });
        }
      }

      return Response.json({
        success: true,
        totalCorrect,
        winners: winners.length,
        emailResults,
      });
    }

    if (path === "/api/admin/clear" && request.method === "POST") {
      return stub.fetch(new Request("http://do/clear", { method: "POST" }));
    }

    if (path === "/api/admin/reset-attempts" && request.method === "POST") {
      return stub.fetch(new Request("http://do/reset-attempts", { method: "POST" }));
    }

    return new Response("Not found", { status: 404 });
  },
};
