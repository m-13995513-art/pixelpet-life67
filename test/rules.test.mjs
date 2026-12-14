// PIXEL PET LIFE · Firestore 安全规则测试 v2（20 组：每条拒绝测试都配一条允许的对照）
// 运行（需要本机装 Java 和 Firebase CLI）：
//   npm install                      （安装 package.json 里的依赖）
//   npm test                         （启动 Firestore 模拟器并运行本文件）
// 判定规则：任何一条失败，进程以非零退出码结束。不允许跳过、不允许把失败改成通过。
import { initializeTestEnvironment, assertSucceeds, assertFails } from "@firebase/rules-unit-testing";
import { readFileSync } from "node:fs";
import { doc, setDoc, getDoc, updateDoc, deleteDoc, serverTimestamp, Timestamp, writeBatch, collection, query, where, getDocs } from "firebase/firestore";

const env = await initializeTestEnvironment({ projectId: "pixel-pet-life", firestore: { rules: readFileSync("firestore.rules", "utf8") } });

// 未登录：必须用 unauthenticatedContext()，不能用 authenticatedContext(null)
const anon = () => env.unauthenticatedContext().firestore();
// 已登录：provider 默认 google.com；authAgeSec 表示登录已经过去多少秒（默认刚登录）
const as = (uid, { provider = "google.com", authAgeSec = 0, email = `${uid}@example.com`, verified = true } = {}) =>
  env.authenticatedContext(uid, {
    firebase: { sign_in_provider: provider },
    auth_time: Math.floor(Date.now() / 1000) - authAgeSec,
    email, email_verified: verified,
  }).firestore();

const seed = (fn) => env.withSecurityRulesDisabled(async (c) => fn(c.firestore()));
const future = (ms) => Timestamp.fromMillis(Date.now() + ms);
const past = (ms) => Timestamp.fromMillis(Date.now() - ms);

// 更新已存在的玩家资料：不带 createdAt（规则要求它保持不变）
const playerUpdate = (uid, extra = {}) => { const { createdAt, ...rest } = playerBody(uid, extra); return rest; };

// 管理员写入：数据和审计记录在同一批次（和 adminpage.html 的 mutate() 一样）
async function adminWrite(db, { actor, role, path, data, action = "TEST", reason = "测试原因", merge = false }) {
  const auditId = "a_" + Math.random().toString(36).slice(2, 12);
  const b = writeBatch(db);
  b.set(doc(db, path), { ...data, auditId }, { merge });
  b.set(doc(db, "adminAuditLogs/" + auditId), {
    actorUid: actor, actorName: actor, actorRole: role, action, targetType: path.split("/")[0], targetId: path.split("/").pop(),
    targetPath: path, prev: "", next: "", reason, ts: serverTimestamp(), result: "SUCCESS",
  });
  return b.commit();
}

// ───────── 初始数据（直接写库，不经过规则） ─────────
await seed(async (db) => {
  const admin = (role, status = "ACTIVE") => ({ role, status, name: role, email: role.toLowerCase() + "@example.com" });
  await setDoc(doc(db, "adminUsers/owner"), admin("OWNER"));
  await setDoc(doc(db, "adminUsers/admin"), admin("ADMIN"));
  await setDoc(doc(db, "adminUsers/mod"), admin("MODERATOR"));
  await setDoc(doc(db, "adminUsers/event"), admin("EVENT_MANAGER"));
  await setDoc(doc(db, "adminUsers/support"), admin("SUPPORT"));
  await setDoc(doc(db, "adminUsers/disabled"), admin("OWNER", "DISABLED"));
  await setDoc(doc(db, "players/p1"), { uid: "p1", name: "玩家一", nameLower: "玩家一", coins: 5, tokens: 0, createdAt: Timestamp.now(), lastActiveAt: Timestamp.now() });
  await setDoc(doc(db, "playerData/p1"), { uid: "p1", json: "{\"secret\":true}", updatedAt: Timestamp.now() });
  await setDoc(doc(db, "pets/p1_1"), { owner: "p1", name: "团子", updatedAt: Timestamp.now() });
  await setDoc(doc(db, "playerDays/2026-01-01_p1"), { uid: "p1", day: "2026-01-01", sec: 60, earned: 5, spent: 0, harvest: 0, purchases: 0, fish: 0, plays: 0, updatedAt: Timestamp.now() });
  await setDoc(doc(db, "players/banned"), { uid: "banned", name: "封禁者", nameLower: "封禁者", coins: 0, tokens: 0, createdAt: Timestamp.now(), lastActiveAt: Timestamp.now() });
  await setDoc(doc(db, "playerStatus/banned"), { status: "BANNED", reason: "测试", updatedBy: "owner", updatedAt: Timestamp.now() });
  await setDoc(doc(db, "playerStatus/p1"), { status: "ACTIVE", reason: "", updatedBy: "owner", updatedAt: Timestamp.now() });
  await setDoc(doc(db, "config/catalog"), { json: "{}" });
  await setDoc(doc(db, "config/public"), { maintenance: false });
  await setDoc(doc(db, "events/live"), { name: "进行中", status: "PUBLISHED", rewardCoins: 100, startAt: past(36e5), endAt: future(36e5) });
  await setDoc(doc(db, "events/draft"), { name: "草稿", status: "DRAFT", rewardCoins: 100, startAt: past(36e5), endAt: future(36e5) });
  await setDoc(doc(db, "grants/g_pending"), { uid: "p1", coins: 50, tokens: 0, reason: "补偿", status: "PENDING", createdBy: "admin", createdAt: Timestamp.now() });
  await setDoc(doc(db, "bugReports/r1"), { uid: "p1", playerName: "玩家一", category: "bug", description: "胡萝卜不见了", screenshot: "", status: "NEW", assignee: "", reply: "", createdAt: Timestamp.now() });
  await setDoc(doc(db, "adminAuditLogs/seed1"), { actorUid: "owner", actorName: "owner", actorRole: "OWNER", action: "SEED", targetType: "x", targetId: "x", targetPath: "x", prev: "", next: "", reason: "seed", ts: Timestamp.now(), result: "SUCCESS" });
});

const results = [];
const t = async (id, name, fn) => {
  try { await fn(); results.push([id, "PASS", name]); }
  catch (e) { results.push([id, "FAIL", name + " ｜ " + (e.message || e).toString().split("\n")[0]]); }
};
const playerBody = (uid, extra = {}) => ({ uid, name: "新玩家", nameLower: "新玩家", coins: 0, tokens: 0, hearts: 0, createdAt: serverTimestamp(), lastActiveAt: serverTimestamp(), level: 1, petCount: 0, plotCount: 0, plantCount: 0, harvestCount: 0, fishCount: 0, goldFish: 0, houseCount: 0, coinsEarned: 0, coinsSpent: 0, purchases: 0, duckCount: 0, plays: {}, best: {}, avatar: 0, provider: "anonymous", gardenLevel: 0, version: "1.1.0", pondUnlocked: false, ...extra });

// 1 未登录
await t(1, "未登录用户不能读 adminUsers / players / playerData", async () => {
  await assertFails(getDoc(doc(anon(), "adminUsers/owner")));
  await assertFails(getDoc(doc(anon(), "players/p1")));
  await assertFails(getDoc(doc(anon(), "playerData/p1")));
});
await t("1c", "对照：未登录用户可以读公开设置 config/public", async () => { await assertSucceeds(getDoc(doc(anon(), "config/public"))); });

// 2 普通玩家伪造管理员
await t(2, "普通玩家不能自己写 adminUsers 把自己变成 OWNER", async () => {
  await assertFails(setDoc(doc(as("player9"), "adminUsers/player9"), { role: "OWNER", status: "ACTIVE", name: "x" }));
});
await t("2c", "对照：OWNER（5 分钟内登录）通过审计写入可以添加管理员", async () => {
  await assertSucceeds(adminWrite(as("owner"), { actor: "owner", role: "OWNER", path: "adminUsers/newbie", data: { role: "SUPPORT", status: "ACTIVE", name: "新人" } }));
});

// 3 普通玩家读别人的资料
await t(3, "普通玩家不能读别人的 players 资料", async () => { await assertFails(getDoc(doc(as("player9"), "players/p1"))); });
await t("3c", "对照：玩家可以读自己的资料", async () => { await seed((db) => setDoc(doc(db, "players/p9"), playerBody("p9"))); await assertSucceeds(getDoc(doc(as("p9"), "players/p9"))); });

// 4 私人存档：只有 OWNER / ADMIN / MODERATOR
await t(4, "普通玩家不能读别人的存档 playerData", async () => { await assertFails(getDoc(doc(as("player9"), "playerData/p1"))); });
await t("4a", "SUPPORT 不能读玩家存档 playerData（只能看基本资料）", async () => { await assertFails(getDoc(doc(as("support"), "playerData/p1"))); });
await t("4b", "对照：MODERATOR 可以读存档 playerData", async () => { await assertSucceeds(getDoc(doc(as("mod"), "playerData/p1"))); });
await t("4c", "对照：SUPPORT 可以读 players 基本资料", async () => { await assertSucceeds(getDoc(doc(as("support"), "players/p1"))); });
await t("4d", "普通玩家不能读别人的宠物 pets", async () => { await assertFails(getDoc(doc(as("player9"), "pets/p1_1"))); });

// 5 MODERATOR 修改金币
await t(5, "MODERATOR 不能发放金币（coins ≠ 0）", async () => {
  await assertFails(adminWrite(as("mod"), { actor: "mod", role: "MODERATOR", path: "grants/g_mod_coins", data: { uid: "p1", coins: 999, tokens: 0, reason: "测试", status: "PENDING", createdBy: "mod", createdAt: serverTimestamp() } }));
});
await t("5c", "对照：ADMIN 可以发放金币", async () => {
  await assertSucceeds(adminWrite(as("admin"), { actor: "admin", role: "ADMIN", path: "grants/g_admin_coins", data: { uid: "p1", coins: 50, tokens: 0, reason: "测试", status: "PENDING", createdBy: "admin", createdAt: serverTimestamp() } }));
});

// 6 SUPPORT 管理管理员 / EVENT_MANAGER 管理管理员
await t(6, "SUPPORT 不能添加或修改管理员", async () => {
  await assertFails(adminWrite(as("support"), { actor: "support", role: "SUPPORT", path: "adminUsers/x1", data: { role: "ADMIN", status: "ACTIVE", name: "x" } }));
});
await t("6b", "EVENT_MANAGER 不能管理管理员", async () => {
  await assertFails(adminWrite(as("event"), { actor: "event", role: "EVENT_MANAGER", path: "adminUsers/x2", data: { role: "ADMIN", status: "ACTIVE", name: "x" } }));
});
await t("6c", "对照：EVENT_MANAGER 可以发布公告", async () => {
  await assertSucceeds(adminWrite(as("event"), { actor: "event", role: "EVENT_MANAGER", path: "announcements/a1", data: { title: "公告", content: "内容", lang: "zh", status: "PUBLISHED", publishAt: serverTimestamp() } }));
});

// 7 ADMIN 提升自己为 OWNER
await t(7, "ADMIN 不能把自己提升为 OWNER（自己改自己的角色）", async () => {
  await assertFails(updateDoc(doc(as("admin"), "adminUsers/admin"), { role: "OWNER" }));
});
await t("7b", "ADMIN 不能修改别人的角色", async () => {
  await assertFails(adminWrite(as("admin"), { actor: "admin", role: "ADMIN", path: "adminUsers/support", data: { role: "OWNER", status: "ACTIVE", name: "SUPPORT" }, merge: true }));
});
await t("7c", "对照：OWNER（刚重新登录）可以把 newbie 从 SUPPORT 改成 ADMIN", async () => {
  await assertSucceeds(adminWrite(as("owner"), { actor: "owner", role: "OWNER", path: "adminUsers/newbie", data: { role: "ADMIN", status: "ACTIVE", name: "新人" }, merge: true }));
});

// 8 已停用管理员
await t(8, "已停用（DISABLED）的管理员访问后台数据被拒", async () => { await assertFails(getDoc(doc(as("disabled"), "players/p1"))); });
await t("8c", "对照：ACTIVE 的 OWNER 能读 players", async () => { await assertSucceeds(getDoc(doc(as("owner"), "players/p1"))); });

// 9 过期登录
await t(9, "登录超过 8 小时的管理员访问被拒", async () => { await assertFails(getDoc(doc(as("owner", { authAgeSec: 9 * 3600 }), "players/p1"))); });
await t("9c", "对照：同一管理员刚登录，可以访问", async () => { await assertSucceeds(getDoc(doc(as("owner"), "players/p1"))); });
await t("9d", "管理员用 Apple 等非白名单方式登录被拒（provider 不是 google/github/facebook）", async () => {
  await assertFails(getDoc(doc(as("owner", { provider: "apple.com" }), "players/p1")));
});

// 10 商店价格
await t(10, "普通玩家不能修改商店价格（config/catalog）", async () => { await assertFails(setDoc(doc(as("player9"), "config/catalog"), { json: "{\"plants\":{}}" })); });
await t("10b", "MODERATOR 不能修改商店价格", async () => {
  await assertFails(adminWrite(as("mod"), { actor: "mod", role: "MODERATOR", path: "config/catalog", data: { json: "{}" } }));
});
await t("10c", "对照：ADMIN 通过审计可以修改价格目录", async () => {
  await assertSucceeds(adminWrite(as("admin"), { actor: "admin", role: "ADMIN", path: "config/catalog", data: { json: "{\"plants\":{}}" } }));
});

// 11 强制审计
await t(11, "改设置但不写审计记录被拒", async () => {
  await assertFails(setDoc(doc(as("owner"), "config/public"), { maintenance: true, updatedAt: serverTimestamp() }));
});
await t("11c", "对照：同批次写审计记录后允许修改设置", async () => {
  await assertSucceeds(adminWrite(as("owner"), { actor: "owner", role: "OWNER", path: "config/public", data: { maintenance: false } }));
});
await t("11d", "审计记录编号不能复用（已用过的 auditId 再次写入被拒）", async () => {
  const db = as("owner");
  const id = "reuse_" + Math.random().toString(36).slice(2);
  const log = { actorUid: "owner", actorName: "owner", actorRole: "OWNER", action: "X", targetType: "config", targetId: "public", targetPath: "config/public", prev: "", next: "", reason: "r", ts: serverTimestamp(), result: "SUCCESS" };
  await assertSucceeds(setDoc(doc(db, "adminAuditLogs/" + id), log));
  await assertFails(setDoc(doc(db, "config/public"), { maintenance: false, auditId: id }));
});

// 12 审计记录不可修改、删除
await t(12, "审计记录不能被修改", async () => { await assertFails(updateDoc(doc(as("owner"), "adminAuditLogs/seed1"), { reason: "被改了" })); });
await t("12b", "审计记录不能被删除（包括 OWNER）", async () => { await assertFails(deleteDoc(doc(as("owner"), "adminAuditLogs/seed1"))); });
await t("12c", "对照：管理员可以新增自己的审计记录", async () => {
  await assertSucceeds(setDoc(doc(as("mod"), "adminAuditLogs/mod_log_1"), { actorUid: "mod", actorName: "mod", actorRole: "MODERATOR", action: "VIEW_PLAYER", targetType: "players", targetId: "p1", targetPath: "players/p1", prev: "", next: "", reason: "", ts: serverTimestamp(), result: "SUCCESS" }));
});

// 13 玩家不能改封禁状态
await t(13, "普通玩家不能解除自己的封禁（改 playerStatus）", async () => {
  await assertFails(setDoc(doc(as("banned"), "playerStatus/banned"), { status: "ACTIVE", reason: "解封", updatedBy: "banned", updatedAt: serverTimestamp() }));
});
await t("13c", "对照：MODERATOR 通过审计可以停用玩家", async () => {
  await assertSucceeds(adminWrite(as("mod"), { actor: "mod", role: "MODERATOR", path: "playerStatus/p1", data: { status: "SUSPENDED", reason: "测试停用", updatedBy: "mod", updatedAt: serverTimestamp(), until: future(864e5) } }));
});

// 14 玩家只能改自己的数据
await t(14, "玩家不能写别人的 players 资料", async () => { await assertFails(setDoc(doc(as("player9"), "players/p1"), playerBody("p1"))); });
await t("14b", "玩家不能把金币写成字符串来造假（coins 必须是整数）", async () => {
  await assertFails(setDoc(doc(as("p9"), "players/p9"), playerUpdate("p9", { coins: "999999" }), { merge: true }));
});
await t("14c", "对照：玩家写自己的、金币是整数的资料允许", async () => {
  await assertSucceeds(setDoc(doc(as("p9"), "players/p9"), playerUpdate("p9", { coins: 300 }), { merge: true }));
});
await t("14d", "玩家不能自己新增金币发放记录（grants）", async () => {
  await assertFails(setDoc(doc(as("p9"), "grants/self_grant"), { uid: "p9", coins: 999999, tokens: 0, reason: "我自己", status: "PENDING", createdBy: "p9", createdAt: serverTimestamp() }));
});
await t("14e", "玩家领取发放时不能把金额改掉", async () => {
  await assertFails(updateDoc(doc(as("p1"), "grants/g_pending"), { status: "APPLIED", claimedAt: serverTimestamp(), coins: 999999 }));
});
await t("14f", "对照：玩家只把 PENDING 改成 APPLIED 允许领取一次", async () => {
  await assertSucceeds(updateDoc(doc(as("p1"), "grants/g_pending"), { status: "APPLIED", claimedAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(as("p1"), "grants/g_pending"), { status: "APPLIED", claimedAt: serverTimestamp() }));
});

// 15 被封禁的玩家不能再写云端
await t(15, "被封禁的玩家不能继续写云端资料", async () => { await assertFails(setDoc(doc(as("banned"), "players/banned"), playerUpdate("banned", { coins: 1 }), { merge: true })); });

// 16 活动奖励防重复领取
await t(16, "同一个活动、同一个玩家只能成功领奖一次", async () => {
  const claim = { eventId: "live", uid: "p9", coins: 100, at: serverTimestamp() };
  await assertSucceeds(setDoc(doc(as("p9"), "eventClaims/live_p9"), claim));
  await assertFails(setDoc(doc(as("p9"), "eventClaims/live_p9"), claim));
  await assertFails(updateDoc(doc(as("p9"), "eventClaims/live_p9"), { coins: 100 }));
});
await t("16b", "草稿活动不能领奖", async () => {
  await assertFails(setDoc(doc(as("p9"), "eventClaims/draft_p9"), { eventId: "draft", uid: "p9", coins: 100, at: serverTimestamp() }));
});
await t("16c", "玩家不能用别人的编号领奖", async () => {
  await assertFails(setDoc(doc(as("p9"), "eventClaims/live_p1"), { eventId: "live", uid: "p1", coins: 100, at: serverTimestamp() }));
});
await t("16d", "玩家不能填一个和奖励不符的金额", async () => {
  await assertFails(setDoc(doc(as("p8"), "eventClaims/live_p8"), { eventId: "live", uid: "p8", coins: 99999, at: serverTimestamp() }));
});

// 17 反馈
await t(17, "玩家不能直接把反馈状态写成 RESOLVED", async () => {
  await assertFails(setDoc(doc(as("p9"), "bugReports/r_fake"), { uid: "p9", playerName: "x", category: "bug", description: "测试内容很长", screenshot: "", status: "RESOLVED", assignee: "", reply: "", createdAt: serverTimestamp() }));
});
await t("17d", "对照：玩家提交正常的反馈（同批次更新 reportLimits）允许", async () => {
  const db = as("p9"); const b = writeBatch(db);
  b.set(doc(db, "reportLimits/p9"), { last: serverTimestamp() });
  b.set(doc(db, "bugReports/r_ok"), { uid: "p9", playerName: "玩家九", category: "bug", description: "正常的反馈内容", screenshot: "", status: "NEW", assignee: "", reply: "", createdAt: serverTimestamp() });
  await assertSucceeds(b.commit());
});
await t("17b", "玩家不能读别人的反馈", async () => { await assertFails(getDoc(doc(as("player9"), "bugReports/r1"))); });
await t("17c", "对照：SUPPORT 通过审计可以回复反馈", async () => {
  await assertSucceeds(adminWrite(as("support"), { actor: "support", role: "SUPPORT", path: "bugReports/r1", data: { status: "REVIEWING", assignee: "support", reply: "我们在看", updatedAt: serverTimestamp() }, merge: true }));
});

// 18 默认拒绝
await t(18, "没有写在规则里的集合，OWNER 也不能写", async () => { await assertFails(setDoc(doc(as("owner"), "random_collection/x"), { a: 1 })); });

// 19 查询
await t(19, "玩家只能查询自己的反馈（不能全量列出）", async () => {
  await assertFails(getDocs(collection(as("player9"), "bugReports")));
  await assertSucceeds(getDocs(query(collection(as("p1"), "bugReports"), where("uid", "==", "p1"))));
});

// 20 完整存档备份（换设备恢复）：只有本人能读写，管理员和其他玩家都不能读原文
await t(20, "玩家可以写入自己的存档备份 playerSaves", async () => {
  await assertSucceeds(setDoc(doc(as("p1"), "playerSaves/p1"), { uid: "p1", packed: "{\"v\":1}", bytes: 8, savedAt: serverTimestamp() }));
});
await t("20b", "对照：玩家可以读取自己的存档备份", async () => { await assertSucceeds(getDoc(doc(as("p1"), "playerSaves/p1"))); });
await t("20c", "其他玩家不能读取别人的存档备份", async () => { await assertFails(getDoc(doc(as("player9"), "playerSaves/p1"))); });
await t("20d", "管理员（OWNER）不能读取玩家存档备份原文", async () => { await assertFails(getDoc(doc(as("owner"), "playerSaves/p1"))); });
await t("20e", "其他玩家不能覆盖别人的存档备份", async () => {
  await assertFails(setDoc(doc(as("player9"), "playerSaves/p1"), { uid: "p1", packed: "x", bytes: 1, savedAt: serverTimestamp() }));
});
await t("20f", "存档备份超过 900000 字符被拒绝", async () => {
  await assertFails(setDoc(doc(as("p1"), "playerSaves/p1"), { uid: "p1", packed: "x".repeat(900001), bytes: 900001, savedAt: serverTimestamp() }));
});
await t("20g", "不能把存档写到别人的编号下（uid 必须是本人）", async () => {
  await assertFails(setDoc(doc(as("p1"), "playerSaves/p1"), { uid: "p9", packed: "{}", bytes: 2, savedAt: serverTimestamp() }));
});

// ───────── 输出 ─────────
console.table(results.map(([id, status, name]) => ({ 编号: id, 结果: status, 说明: name })));
const failed = results.filter((r) => r[1] === "FAIL");
console.log(`\n结果：${results.length - failed.length}/${results.length} 通过` + (failed.length ? `，失败 ${failed.length} 条` : ""));
await env.cleanup();
process.exit(failed.length ? 1 : 0);
