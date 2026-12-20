import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import app from "../src/app";
import { prisma } from "../src/lib/prisma";
import { resetDatabase } from "./helpers";

describe("Auth API", () => {
  let accessToken: string;
  let refreshToken: string;

  beforeAll(async () => {
    await resetDatabase();
    const res = await request(app).post("/api/auth/register").send({
      email: "auth-test@example.com",
      password: "Password123!",
      name: "Auth User",
    });

    expect(res.status).toBe(201);
    expect(res.body.accessToken).toBeDefined();
    expect(res.body.token).toBe(res.body.accessToken);
    expect(res.body.refreshToken).toBeDefined();
    accessToken = res.body.accessToken;
    refreshToken = res.body.refreshToken;
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("rejects weak password and invalid email on register", async () => {
    const res = await request(app).post("/api/auth/register").send({
      email: "not-an-email",
      password: "123",
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Validation failed");
  });

  it("rejects duplicate email with 409", async () => {
    const res = await request(app).post("/api/auth/register").send({
      email: "auth-test@example.com",
      password: "Password123!",
    });
    expect(res.status).toBe(409);
  });

  it("registers a new user and returns tokens", async () => {
    const res = await request(app).post("/api/auth/register").send({
      email: "new-auth@example.com",
      password: "Password123!",
    });

    expect(res.status).toBe(201);
    expect(res.body).toHaveProperty("token");
    expect(res.body).toHaveProperty("accessToken");
    expect(res.body).toHaveProperty("refreshToken");
  });

  it("logs in with valid credentials", async () => {
    const res = await request(app).post("/api/auth/login").send({
      email: "auth-test@example.com",
      password: "Password123!",
    });

    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty("token");
    expect(res.body).toHaveProperty("refreshToken");
  });

  it("rejects login with wrong password", async () => {
    const res = await request(app).post("/api/auth/login").send({
      email: "auth-test@example.com",
      password: "WrongPassword!",
    });

    expect(res.status).toBe(401);
  });

  it("requires valid token for protected routes", async () => {
    const res = await request(app).get("/api/auth/me");
    expect(res.status).toBe(401);
  });

  it("accepts valid token and returns profile without password", async () => {
    const res = await request(app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${accessToken}`);

    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe("auth-test@example.com");
    expect(res.body.user.name).toBe("Auth User");
    expect(res.body.user.password).toBeUndefined();
  });

  it("updates profile name", async () => {
    const res = await request(app)
      .patch("/api/auth/me")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ name: "Updated Name" });

    expect(res.status).toBe(200);
    expect(res.body.user.name).toBe("Updated Name");
  });

  it("rotates refresh tokens and revokes all sessions on reuse", async () => {
    const secondLogin = await request(app).post("/api/auth/login").send({
      email: "auth-test@example.com",
      password: "Password123!",
    });
    const otherSessionRefresh = secondLogin.body.refreshToken;

    const refreshed = await request(app)
      .post("/api/auth/refresh")
      .send({ refreshToken });

    expect(refreshed.status).toBe(200);
    expect(refreshed.body.accessToken).toBeDefined();
    expect(refreshed.body.refreshToken).not.toBe(refreshToken);

    // Riuso del vecchio token già revocato: deve revocare TUTTE le sessioni dell'utente
    const reused = await request(app)
      .post("/api/auth/refresh")
      .send({ refreshToken });
    expect(reused.status).toBe(401);

    const otherCheck = await request(app)
      .post("/api/auth/refresh")
      .send({ refreshToken: otherSessionRefresh });
    expect(otherCheck.status).toBe(401);

    // Nuovi token via login per il test successivo
    const fresh = await request(app).post("/api/auth/login").send({
      email: "auth-test@example.com",
      password: "Password123!",
    });
    refreshToken = fresh.body.refreshToken;
  });

  it("revokes refresh token on logout", async () => {
    const logoutRes = await request(app)
      .post("/api/auth/logout")
      .send({ refreshToken });
    expect(logoutRes.status).toBe(204);

    const afterLogout = await request(app)
      .post("/api/auth/refresh")
      .send({ refreshToken });
    expect(afterLogout.status).toBe(401);
  });

  it("changes password and revokes existing refresh tokens", async () => {
    const loginRes = await request(app).post("/api/auth/login").send({
      email: "auth-test@example.com",
      password: "Password123!",
    });
    const oldRefresh = loginRes.body.refreshToken;

    const changeRes = await request(app)
      .post("/api/auth/change-password")
      .set("Authorization", `Bearer ${loginRes.body.accessToken}`)
      .send({
        currentPassword: "Password123!",
        newPassword: "NewPassword456!",
      });
    expect(changeRes.status).toBe(200);

    const revokedCheck = await request(app)
      .post("/api/auth/refresh")
      .send({ refreshToken: oldRefresh });
    expect(revokedCheck.status).toBe(401);

    const newLogin = await request(app).post("/api/auth/login").send({
      email: "auth-test@example.com",
      password: "NewPassword456!",
    });
    expect(newLogin.status).toBe(200);
  });

  it("deletes account permanently", async () => {
    const temp = await request(app).post("/api/auth/register").send({
      email: "delete-me@example.com",
      password: "Password123!",
    });
    const delRes = await request(app)
      .delete("/api/auth/me")
      .set("Authorization", `Bearer ${temp.body.accessToken}`);
    expect(delRes.status).toBe(204);

    const loginAfter = await request(app).post("/api/auth/login").send({
      email: "delete-me@example.com",
      password: "Password123!",
    });
    expect(loginAfter.status).toBe(401);
  });
});

describe("Task API", () => {
  let taskToken: string;
  let taskId: string;

  beforeAll(async () => {
    const res = await request(app).post("/api/auth/register").send({
      email: "task-test@example.com",
      password: "Password123!",
      name: "Task User",
    });
    taskToken = res.body.accessToken;
  });

  it("creates a new task", async () => {
    const res = await request(app)
      .post("/api/tasks")
      .set("Authorization", `Bearer ${taskToken}`)
      .send({ title: "Test Task", description: "First searchable task" });

    expect(res.status).toBe(201);
    expect(res.body.title).toBe("Test Task");
    expect(res.body.completed).toBe(false);
    taskId = res.body.id;
  });

  it("lists user tasks with pagination and search", async () => {
    const res = await request(app)
      .get("/api/tasks?search=searchable&page=1&limit=5&sortBy=createdAt&order=desc")
      .set("Authorization", `Bearer ${taskToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data).toBeDefined();
    expect(Array.isArray(res.body.data)).toBe(true);
    expect(res.body.data.length).toBe(1);
    expect(res.body.pagination).toEqual({
      total: 1,
      page: 1,
      limit: 5,
      totalPages: 1,
    });
  });

  it("rejects invalid pagination query params", async () => {
    const res = await request(app)
      .get("/api/tasks?limit=99999")
      .set("Authorization", `Bearer ${taskToken}`);
    expect(res.status).toBe(400);
  });

  it("updates task completion", async () => {
    const res = await request(app)
      .patch(`/api/tasks/${taskId}`)
      .set("Authorization", `Bearer ${taskToken}`)
      .send({ completed: true });

    expect(res.status).toBe(200);
    expect(res.body.completed).toBe(true);
  });

  it("deletes a task", async () => {
    const res = await request(app)
      .delete(`/api/tasks/${taskId}`)
      .set("Authorization", `Bearer ${taskToken}`);

    expect(res.status).toBe(204);
  });

  it("rejects unauthenticated access", async () => {
    const res = await request(app).get("/api/tasks");
    expect(res.status).toBe(401);
  });
});
