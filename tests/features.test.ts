import fs from "fs";
import http from "http";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import app from "../src/app";
import { prisma } from "../src/lib/prisma";
import { emitNotification } from "../src/lib/events";
import { escapeCsvCell } from "../src/services/analytics.service";
import { checkDueDateReminders } from "../src/services/reminder.service";
import { processRecurringTasks } from "../src/services/recurrence.service";
import { resetDatabase } from "./helpers";

const TINY_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex"
);

describe("Projects, Tags, Collaboration, Attachments & Analytics", () => {
  let tokenA: string;
  let userBId: string;
  let tokenB: string;
  let projectAId: string;
  let tagAId: string;
  let taskAId: string;

  beforeAll(async () => {
    await resetDatabase();

    const userA = await request(app).post("/api/auth/register").send({
      email: "alice@example.com",
      password: "Password123!",
      name: "Alice",
    });
    tokenA = userA.body.accessToken;

    const userB = await request(app).post("/api/auth/register").send({
      email: "bob@example.com",
      password: "Password123!",
      name: "Bob",
    });
    userBId = userB.body.user.id;
    tokenB = userB.body.accessToken;
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("enforces ownership isolation on projects and tags", async () => {
    const projectRes = await request(app)
      .post("/api/projects")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ name: "Alice Project", color: "#3498DB" });
    expect(projectRes.status).toBe(201);
    projectAId = projectRes.body.id;

    // Project detail & empty PATCH validation
    const projectDetail = await request(app)
      .get(`/api/projects/${projectAId}`)
      .set("Authorization", `Bearer ${tokenA}`);
    expect(projectDetail.status).toBe(200);
    expect(projectDetail.body.name).toBe("Alice Project");

    const projectEmptyPatch = await request(app)
      .patch(`/api/projects/${projectAId}`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({});
    expect(projectEmptyPatch.status).toBe(400);

    const projectCrossGet = await request(app)
      .get(`/api/projects/${projectAId}`)
      .set("Authorization", `Bearer ${tokenB}`);
    expect(projectCrossGet.status).toBe(404);

    const tagRes = await request(app)
      .post("/api/tags")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ name: "urgent", color: "#FF5733" });
    expect(tagRes.status).toBe(201);
    tagAId = tagRes.body.id;

    // Duplicate tag name for same user returns 409
    const dupTag = await request(app)
      .post("/api/tags")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ name: "urgent" });
    expect(dupTag.status).toBe(409);

    // Bob CAN create a tag with the same name in his own scope
    const bobTag = await request(app)
      .post("/api/tags")
      .set("Authorization", `Bearer ${tokenB}`)
      .send({ name: "urgent" });
    expect(bobTag.status).toBe(201);

    // Bob cannot reference Alice's project or tag when creating a task
    const crossProject = await request(app)
      .post("/api/tasks")
      .set("Authorization", `Bearer ${tokenB}`)
      .send({ title: "Hijack", projectId: projectAId });
    expect(crossProject.status).toBe(404);

    const crossTag = await request(app)
      .post("/api/tasks")
      .set("Authorization", `Bearer ${tokenB}`)
      .send({ title: "Hijack tag", tagIds: [tagAId] });
    expect(crossTag.status).toBe(404);

    // Bob cannot delete Alice's tag
    const crossDel = await request(app)
      .delete(`/api/tags/${tagAId}`)
      .set("Authorization", `Bearer ${tokenB}`);
    expect(crossDel.status).toBe(404);
  });

  it("supports task creation, subtasks, recurrence, and bulk actions", async () => {
    const dueTomorrow = new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString();
    const taskRes = await request(app)
      .post("/api/tasks")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({
        title: "=SUM(1,1) Report",
        description: "Quarterly, summary",
        priority: "HIGH",
        dueDate: dueTomorrow,
        projectId: projectAId,
        tagIds: [tagAId],
      });
    expect(taskRes.status).toBe(201);
    taskAId = taskRes.body.id;

    // Recurrence creation + duplicate 409
    const recRes = await request(app)
      .post(`/api/tasks/${taskAId}/recurrence`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ frequency: "WEEKLY", interval: 1 });
    expect(recRes.status).toBe(201);

    const recDup = await request(app)
      .post(`/api/tasks/${taskAId}/recurrence`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ frequency: "WEEKLY" });
    expect(recDup.status).toBe(409);

    // Subtask creation
    const subRes = await request(app)
      .post(`/api/tasks/${taskAId}/subtasks`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ title: "Subtask 1" });
    expect(subRes.status).toBe(201);

    // Bulk complete & delete
    const t2 = await request(app)
      .post("/api/tasks")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ title: "Bulk 1" });
    const bulkComp = await request(app)
      .patch("/api/tasks/bulk/complete")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ taskIds: [t2.body.id] });
    expect(bulkComp.status).toBe(200);

    const bulkDel = await request(app)
      .delete("/api/tasks/bulk/delete")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ taskIds: [t2.body.id] });
    expect(bulkDel.status).toBe(200);
  });

  it("enforces VIEWER vs EDITOR roles and creates notifications with sender name", async () => {
    // Share as VIEWER
    const shareRes = await request(app)
      .post(`/api/tasks/${taskAId}/share`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ userId: userBId, role: "VIEWER" });
    expect(shareRes.status).toBe(201);

    // Bob can list shared task with includeShared=true
    const sharedList = await request(app)
      .get("/api/tasks?includeShared=true")
      .set("Authorization", `Bearer ${tokenB}`);
    expect(sharedList.status).toBe(200);
    expect(sharedList.body.data.some((t: { id: string }) => t.id === taskAId)).toBe(
      true
    );

    // VIEWER cannot PATCH task or create subtask
    const viewerPatch = await request(app)
      .patch(`/api/tasks/${taskAId}`)
      .set("Authorization", `Bearer ${tokenB}`)
      .send({ title: "Should fail" });
    expect(viewerPatch.status).toBe(404);

    const viewerSub = await request(app)
      .post(`/api/tasks/${taskAId}/subtasks`)
      .set("Authorization", `Bearer ${tokenB}`)
      .send({ title: "Should fail" });
    expect(viewerSub.status).toBe(404);

    // VIEWER can comment, which notifies Alice with Bob's real name
    const commentRes = await request(app)
      .post(`/api/tasks/${taskAId}/comments`)
      .set("Authorization", `Bearer ${tokenB}`)
      .send({ content: "Looks good!" });
    expect(commentRes.status).toBe(201);

    const bobNotifs = await request(app)
      .get("/api/notifications")
      .set("Authorization", `Bearer ${tokenB}`);
    expect(bobNotifs.status).toBe(200);
    expect(bobNotifs.body[0].message).toContain("Alice");

    const aliceNotifs = await request(app)
      .get("/api/notifications")
      .set("Authorization", `Bearer ${tokenA}`);
    expect(aliceNotifs.status).toBe(200);
    expect(aliceNotifs.body.some((n: { message: string }) => n.message.includes("Bob"))).toBe(
      true
    );

    const readAll = await request(app)
      .patch("/api/notifications/read-all")
      .set("Authorization", `Bearer ${tokenB}`);
    expect(readAll.status).toBe(200);

    // Upgrade Bob to EDITOR via PATCH (without deleting/recreating)
    const rolePatch = await request(app)
      .patch(`/api/tasks/${taskAId}/share/${userBId}`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ role: "EDITOR" });
    expect(rolePatch.status).toBe(200);
    expect(rolePatch.body.role).toBe("EDITOR");

    // EDITOR can update title, but NOT projectId
    const editorOk = await request(app)
      .patch(`/api/tasks/${taskAId}`)
      .set("Authorization", `Bearer ${tokenB}`)
      .send({ title: "=SUM(1,1) Report Edited" });
    expect(editorOk.status).toBe(200);

    const editorForbidden = await request(app)
      .patch(`/api/tasks/${taskAId}`)
      .set("Authorization", `Bearer ${tokenB}`)
      .send({ projectId: null });
    expect(editorForbidden.status).toBe(403);
  });

  it("validates attachment magic bytes, serves protected downloads, and cleans up on delete", async () => {
    // Reject spoofed file claiming to be PNG
    const spoofed = await request(app)
      .patch(`/api/tasks/${taskAId}/attachment`)
      .set("Authorization", `Bearer ${tokenA}`)
      .attach("file", Buffer.from("not really a png"), {
        filename: "fake.png",
        contentType: "image/png",
      });
    expect(spoofed.status).toBe(400);

    // Upload real PNG
    const uploaded = await request(app)
      .patch(`/api/tasks/${taskAId}/attachment`)
      .set("Authorization", `Bearer ${tokenA}`)
      .attach("file", TINY_PNG, {
        filename: "pixel.png",
        contentType: "image/png",
      });
    expect(uploaded.status).toBe(200);

    // Download works for owner and sets Content-Disposition: attachment
    const downloaded = await request(app)
      .get(`/api/tasks/${taskAId}/attachment`)
      .set("Authorization", `Bearer ${tokenA}`);
    expect(downloaded.status).toBe(200);
    expect(downloaded.headers["content-disposition"]).toContain("attachment");

    // Raw filesystem path must NOT leak in API response
    expect(uploaded.body.task.attachmentPath).toBeUndefined();
    expect(uploaded.body.task.hasAttachment).toBe(true);
    expect(uploaded.body.task.attachmentUrl).toBe(
      `/api/tasks/${taskAId}/attachment`
    );

    // Third user cannot download Alice's attachment
    const charlie = await request(app).post("/api/auth/register").send({
      email: "charlie@example.com",
      password: "Password123!",
    });
    const forbidden = await request(app)
      .get(`/api/tasks/${taskAId}/attachment`)
      .set("Authorization", `Bearer ${charlie.body.accessToken}`);
    expect(forbidden.status).toBe(404);

    // Delete attachment
    const deleted = await request(app)
      .delete(`/api/tasks/${taskAId}/attachment`)
      .set("Authorization", `Bearer ${tokenA}`);
    expect(deleted.status).toBe(204);
  });

  it("returns analytics stats and safe escaped CSV export", async () => {
    const stats = await request(app)
      .get("/api/analytics/stats")
      .set("Authorization", `Bearer ${tokenA}`);
    expect(stats.status).toBe(200);
    expect(stats.body.totalTasks).toBeGreaterThan(0);

    const csv = await request(app)
      .get("/api/analytics/export")
      .set("Authorization", `Bearer ${tokenA}`);
    expect(csv.status).toBe(200);
    expect(csv.headers["content-type"]).toContain("text/csv");
    expect(csv.text).toContain('"\'=SUM(1,1) Report Edited"');
    expect(escapeCsvCell("=cmd|calc")).toBe('"\'=cmd|calc"');
  });

  it("creates due-date reminders once per day without mutating now", async () => {
    const firstRun = await checkDueDateReminders();
    expect(firstRun).toBe(1);
    const secondRun = await checkDueDateReminders();
    expect(secondRun).toBe(0);
  });

  it("processes recurring tasks using calendar intervals", async () => {
    const beforeCount = await prisma.task.count({
      where: { title: "=SUM(1,1) Report Edited" },
    });

    await processRecurringTasks();
    const afterFirstRun = await prisma.task.count({
      where: { title: "=SUM(1,1) Report Edited" },
    });
    expect(afterFirstRun).toBe(beforeCount + 1);

    // Subito dopo non deve rigenerare un'altra istanza
    await processRecurringTasks();
    const afterSecondRun = await prisma.task.count({
      where: { title: "=SUM(1,1) Report Edited" },
    });
    expect(afterSecondRun).toBe(afterFirstRun);
  });

  it("streams real-time notifications over SSE", async () => {
    const server = app.listen(0);
    const address = server.address() as { port: number };

    try {
      const received = await new Promise<string>((resolve, reject) => {
        let buffer = "";
        const req = http.request(
          {
            hostname: "127.0.0.1",
            port: address.port,
            path: "/api/notifications/stream",
            headers: { Authorization: `Bearer ${tokenB}` },
          },
          (res) => {
            expect(res.headers["content-type"]).toContain("text/event-stream");
            res.on("data", (chunk: Buffer) => {
              buffer += chunk.toString("utf8");
              if (buffer.includes("event: connected") && !buffer.includes("event: notification")) {
                emitNotification(userBId, {
                  id: "sse-test-1",
                  userId: userBId,
                  type: "TASK_UPDATED",
                  message: "Live SSE test!",
                  read: false,
                  taskId: taskAId,
                  createdAt: new Date(),
                });
              }
              if (buffer.includes("Live SSE test!")) {
                req.destroy();
                resolve(buffer);
              }
            });
          }
        );
        req.on("error", reject);
        req.end();
      });

      expect(received).toContain("event: connected");
      expect(received).toContain("event: notification");
      expect(received).toContain("Live SSE test!");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("deletes user attachment files from disk on account deletion", async () => {
    const tempUser = await request(app).post("/api/auth/register").send({
      email: "file-cleanup@example.com",
      password: "Password123!",
    });
    const tempTask = await request(app)
      .post("/api/tasks")
      .set("Authorization", `Bearer ${tempUser.body.accessToken}`)
      .send({ title: "With file" });
    const uploaded = await request(app)
      .patch(`/api/tasks/${tempTask.body.id}/attachment`)
      .set("Authorization", `Bearer ${tempUser.body.accessToken}`)
      .attach("file", TINY_PNG, {
        filename: "cleanup.png",
        contentType: "image/png",
      });
    expect(uploaded.body.task.attachmentPath).toBeUndefined();
    expect(uploaded.body.task.hasAttachment).toBe(true);

    const dbTask = await prisma.task.findUnique({
      where: { id: tempTask.body.id },
      select: { attachmentPath: true },
    });
    const filePath = dbTask!.attachmentPath as string;
    expect(fs.existsSync(filePath)).toBe(true);

    const delAccount = await request(app)
      .delete("/api/auth/me")
      .set("Authorization", `Bearer ${tempUser.body.accessToken}`);
    expect(delAccount.status).toBe(204);
    expect(fs.existsSync(filePath)).toBe(false);
  });

  it("sorts tasks by real priority severity, inherits subtask owner, deletes subtask files, and removes recurrence atomically", async () => {
    const owner = await request(app).post("/api/auth/register").send({
      email: "prio-owner@example.com",
      password: "Password123!",
    });
    const editor = await request(app).post("/api/auth/register").send({
      email: "prio-editor@example.com",
      password: "Password123!",
    });
    const ownerToken = owner.body.accessToken;
    const editorToken = editor.body.accessToken;

    const low = await request(app)
      .post("/api/tasks")
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ title: "Low", priority: "LOW" });
    const high = await request(app)
      .post("/api/tasks")
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ title: "High", priority: "HIGH" });
    await request(app)
      .post("/api/tasks")
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ title: "Med", priority: "MEDIUM" });

    // Priority DESC must be HIGH, MEDIUM, LOW (not alphabetical MEDIUM, LOW, HIGH)
    const sorted = await request(app)
      .get("/api/tasks?sortBy=priority&order=desc")
      .set("Authorization", `Bearer ${ownerToken}`);
    expect(sorted.status).toBe(200);
    expect(sorted.body.data.map((t: { priority: string }) => t.priority)).toEqual([
      "HIGH",
      "MEDIUM",
      "LOW",
    ]);

    // Share parent task with EDITOR and let EDITOR create a subtask with an attachment
    await request(app)
      .post(`/api/tasks/${high.body.id}/share`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ userId: editor.body.user.id, role: "EDITOR" });

    const sub = await request(app)
      .post(`/api/tasks/${high.body.id}/subtasks`)
      .set("Authorization", `Bearer ${editorToken}`)
      .send({ title: "Editor subtask" });
    expect(sub.status).toBe(201);
    expect(sub.body.userId).toBe(owner.body.user.id);

    await request(app)
      .patch(`/api/tasks/${sub.body.id}/attachment`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .attach("file", TINY_PNG, {
        filename: "sub.png",
        contentType: "image/png",
      });
    const subDb = await prisma.task.findUnique({
      where: { id: sub.body.id },
      select: { attachmentPath: true },
    });
    const subFilePath = subDb!.attachmentPath as string;
    expect(fs.existsSync(subFilePath)).toBe(true);

    // Recurrence delete must reset isRecurring atomically
    await request(app)
      .post(`/api/tasks/${low.body.id}/recurrence`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ frequency: "DAILY" });
    const delRec = await request(app)
      .delete(`/api/tasks/${low.body.id}/recurrence`)
      .set("Authorization", `Bearer ${ownerToken}`);
    expect(delRec.status).toBe(204);
    const lowAfter = await request(app)
      .get(`/api/tasks/${low.body.id}`)
      .set("Authorization", `Bearer ${ownerToken}`);
    expect(lowAfter.body.isRecurring).toBe(false);

    // Deleting parent task must also remove subtask attachment file from disk
    const delParent = await request(app)
      .delete(`/api/tasks/${high.body.id}`)
      .set("Authorization", `Bearer ${ownerToken}`);
    expect(delParent.status).toBe(204);
    expect(fs.existsSync(subFilePath)).toBe(false);
  });

  it("handles 404 routes and malformed JSON cleanly", async () => {
    const notFound = await request(app).get("/api/does-not-exist");
    expect(notFound.status).toBe(404);

    const badJson = await request(app)
      .post("/api/auth/login")
      .set("Content-Type", "application/json")
      .send("{invalid");
    expect(badJson.status).toBe(400);
    expect(badJson.body.error).toBe("Invalid JSON payload");

    const docsJson = await request(app).get("/docs.json");
    expect(docsJson.status).toBe(200);
    expect(docsJson.body.openapi).toBe("3.0.0");
  });
});
