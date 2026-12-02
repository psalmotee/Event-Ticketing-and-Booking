import { currentUserService, loginService, signupService } from "../services/authService.js";
import { requireUser } from "../http/guards.js";

function sendJson(response, status, body) {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
  });
  response.end(payload);
}

export function registerAuthRoutes(router, repository) {
  router.add("POST", "/api/auth/signup", async (_request, response, _params, body) => {
    sendJson(response, 201, await signupService(repository, body));
  });
  router.add("POST", "/api/auth/login", async (_request, response, _params, body) => {
    sendJson(response, 200, await loginService(repository, body));
  });
  router.get("/api/auth/me", async (request, response) => {
    const user = requireUser(request);
    sendJson(response, 200, { user: await currentUserService(repository, user.id) });
  });
}
