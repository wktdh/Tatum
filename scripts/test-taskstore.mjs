import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  TASK_RECOVERED_ERROR,
  TASK_STORE_TTL_MS,
  closeTaskStore,
  completeTask,
  flushTaskStore,
  initTaskStore,
  listStoredTasks,
  pruneTaskStore,
  readTask,
  recordTask,
  resolvedFromParams,
} from '../lib/taskstore.mjs';

const root = await mkdtemp(path.join(os.tmpdir(), 'tatum-taskstore-test-'));
const tasksRoot = path.join(root, 'data', 'tasks');
const indexFile = path.join(tasksRoot, 'index.json');
const resultsDir = path.join(tasksRoot, 'results');
const BASE = 1_800_000_000_000;
const TTL = 60_000;
const readIndex = async () => JSON.parse(await readFile(indexFile, 'utf8'));

try {
  /* ---------- 1. 参数摘要：不含大字段，缺失 strength 不写 null ---------- */
  const summary = resolvedFromParams({
    prompt: '一只猫',
    negativePrompt: '水印',
    ratio: '16:9',
    count: 2,
    strength: 0.65,
    quality: 'high',
    style: 'none',
    skillStyle: '冷色',
    template: { id: 'tpl-1', name: '头像模板', version: 2, values: { subject: '猫' } },
    templateValues: { subject: '猫' },
    refImages: ['data:image/png;base64,' + 'R'.repeat(2000)],
    mask: 'data:image/png;base64,' + 'M'.repeat(2000),
    firstFrame: 'data:image/png;base64,' + 'F'.repeat(2000),
  });
  assert.equal(summary.prompt, '一只猫');
  assert.equal(summary.ratio, '16:9');
  assert.equal(summary.count, 2);
  assert.equal(summary.strength, 0.65);
  assert.equal(summary.template.name, '头像模板');
  assert.deepEqual(summary.templateValues, { subject: '猫' });
  assert.equal('refImages' in summary, false);
  assert.equal('mask' in summary, false);
  assert.equal('firstFrame' in summary, false);

  const noStrength = resolvedFromParams({ prompt: 'x', style: undefined });
  assert.equal('strength' in noStrength, false);
  assert.equal(noStrength.style, 'none');
  assert.equal('strength' in JSON.parse(JSON.stringify(noStrength)), false);

  /* ---------- 2. 初始化与 queued 落盘 ---------- */
  const init = initTaskStore(root, { ttlMs: TTL, now: BASE });
  assert.deepEqual(init, { loaded: 0, recovered: 0, removed: 0 });

  const aliceTask = {
    id: randomUUID(),
    userId: 'alice',
    kind: 'text2image',
    status: 'queued',
    stage: '任务已创建',
    progress: 0,
    error: null,
    provider: 'openai',
    createdAt: BASE + 100,
    source: 'ui',
    params: {
      prompt: '一只猫',
      negativePrompt: '水印',
      ratio: '16:9',
      count: 2,
      strength: 0.65,
      quality: 'high',
      style: 'none',
      skillStyle: '冷色',
      template: { id: 'tpl-1', name: '头像模板', version: 2, values: { subject: '猫' } },
      templateValues: { subject: '猫' },
      refImages: ['data:image/png;base64,' + 'R'.repeat(5000)],
      mask: 'data:image/png;base64,' + 'M'.repeat(5000),
    },
    items: [],
  };
  assert.equal(recordTask(aliceTask), true);
  flushTaskStore();

  let idx = await readIndex();
  assert.equal(idx.version, 1);
  assert.equal(idx.tasks.length, 1);
  assert.equal(idx.tasks[0].id, aliceTask.id);
  assert.equal(idx.tasks[0].status, 'queued');
  assert.equal(idx.tasks[0].userId, 'alice');
  assert.equal(idx.tasks[0].resolved.prompt, '一只猫');
  assert.equal(idx.tasks[0].resolved.strength, 0.65);
  assert.equal(idx.tasks[0].resolved.template.name, '头像模板');
  assert.deepEqual(idx.tasks[0].items, []);
  const rawQueued = await readFile(indexFile, 'utf8');
  assert.equal(rawQueued.includes('RRRR'), false, '索引不应包含参考图 dataURL');
  assert.equal(rawQueued.includes('MMMM'), false, '索引不应包含蒙版 dataURL');
  assert.equal(rawQueued.includes('refImages'), false, '索引不应包含参考图字段');
  assert.equal(rawQueued.includes('mask'), false, '索引不应包含蒙版字段');

  const fromMem = await readTask(aliceTask.id, 'alice');
  assert.equal(fromMem.status, 'queued');
  assert.deepEqual(fromMem.items, []);
  assert.equal(await readTask(aliceTask.id, 'bob'), null, '其他用户不可见');

  /* ---------- 3. running 状态更新 ---------- */
  aliceTask.status = 'running';
  aliceTask.stage = '第 1/2 张 · 生成中';
  aliceTask.progress = 42;
  aliceTask.startedAt = BASE + 200;
  assert.equal(recordTask(aliceTask), true);
  flushTaskStore();
  idx = await readIndex();
  assert.equal(idx.tasks[0].status, 'running');
  assert.equal(idx.tasks[0].stage, '第 1/2 张 · 生成中');
  assert.equal(idx.tasks[0].progress, 42);
  assert.equal(idx.tasks[0].startedAt, BASE + 200);

  /* ---------- 4. 成功完成：结果项写文件，索引只留描述符 ---------- */
  const item0 = {
    dataUrl: 'data:image/png;base64,' + 'A'.repeat(400),
    mime: 'image/png',
    width: 1024,
    height: 1024,
    seed: '12345',
    mock: false,
    kind: 'image',
  };
  const item1 = {
    dataUrl: 'data:image/jpeg;base64,' + 'B'.repeat(300),
    mime: 'image/jpeg',
    width: 512,
    height: 512,
    seed: '12346',
    kind: 'image',
  };
  aliceTask.status = 'succeeded';
  aliceTask.progress = 100;
  aliceTask.stage = '完成';
  aliceTask.finishedAt = BASE + 5000;
  aliceTask.items = [item0, item1];
  await completeTask(aliceTask);

  idx = await readIndex();
  assert.equal(idx.tasks.length, 1);
  assert.equal(idx.tasks[0].status, 'succeeded');
  assert.equal(idx.tasks[0].items.length, 2);
  assert.deepEqual(
    idx.tasks[0].items.map((it) => it.file),
    ['0.json', '1.json']
  );
  assert.equal(idx.tasks[0].items[0].width, 1024);
  assert.equal(idx.tasks[0].items[0].height, 1024);
  assert.equal(idx.tasks[0].items[0].mime, 'image/png');
  assert.equal(idx.tasks[0].items[0].seed, '12345');
  assert.equal(idx.tasks[0].items[1].width, 512);
  assert.equal(idx.tasks[0].items[1].seed, '12346');
  const rawDone = await readFile(indexFile, 'utf8');
  assert.equal(rawDone.includes('base64'), false, '索引不应包含结果内容');
  assert.equal(existsSync(path.join(resultsDir, aliceTask.id, '0.json')), true);
  assert.equal(existsSync(path.join(resultsDir, aliceTask.id, '1.json')), true);
  assert.deepEqual(JSON.parse(await readFile(path.join(resultsDir, aliceTask.id, '0.json'), 'utf8')), item0);
  assert.deepEqual(JSON.parse(await readFile(path.join(resultsDir, aliceTask.id, '1.json'), 'utf8')), item1);

  const doneTask = await readTask(aliceTask.id, 'alice');
  assert.equal(doneTask.status, 'succeeded');
  assert.equal(doneTask.items.length, 2);
  assert.deepEqual(doneTask.items[0], item0);
  assert.deepEqual(doneTask.items[1], item1);
  assert.equal(doneTask.resolved.templateValues.subject, '猫');
  assert.equal(doneTask.finishedAt, BASE + 5000);

  // 终态不被迟到的中间状态覆盖
  assert.equal(recordTask({ ...aliceTask, status: 'running', stage: '旧状态' }), false);
  flushTaskStore();
  idx = await readIndex();
  assert.equal(idx.tasks[0].status, 'succeeded');
  assert.equal(idx.tasks[0].items.length, 2);

  const aliceList = listStoredTasks('alice');
  assert.equal(aliceList.length, 1);
  assert.equal(aliceList[0].itemCount, 2);
  assert.equal(aliceList[0].items.length, 2);
  assert.equal('dataUrl' in aliceList[0].items[0], false);
  assert.equal(aliceList[0].resolved.prompt, '一只猫');
  assert.deepEqual(listStoredTasks('bob'), []);
  assert.equal(listStoredTasks('alice', { limit: 1 }).length, 1);

  /* ---------- 5. 失败任务落盘 ---------- */
  const bobTask = {
    id: randomUUID(),
    userId: 'bob',
    kind: 'image2video',
    status: 'failed',
    stage: '失败',
    progress: 0,
    error: '上游返回超时',
    provider: 'ark',
    createdAt: BASE + 600,
    finishedAt: BASE + 900,
    source: 'ui',
    params: { prompt: '落日', ratio: '16:9', count: 1, duration: 5 },
    items: [],
  };
  await completeTask(bobTask);
  idx = await readIndex();
  const bobMeta = idx.tasks.find((t) => t.id === bobTask.id);
  assert.equal(bobMeta.status, 'failed');
  assert.equal(bobMeta.error, '上游返回超时');
  assert.deepEqual(bobMeta.items, []);
  assert.equal(existsSync(path.join(resultsDir, bobTask.id)), false);
  const bobList = listStoredTasks('bob');
  assert.equal(bobList.length, 1);
  assert.equal(bobList[0].status, 'failed');
  assert.equal(bobList[0].error, '上游返回超时');
  assert.equal((await readTask(bobTask.id, 'bob')).status, 'failed');

  /* ---------- 6. 对外 API 任务不进入本存储 ---------- */
  const apiTask = {
    id: randomUUID(),
    userId: 'alice',
    kind: 'text2image',
    status: 'running',
    stage: '运行中',
    progress: 10,
    provider: 'openai',
    createdAt: BASE + 700,
    source: 'api',
    params: { prompt: 'api 任务' },
    items: [],
  };
  assert.equal(recordTask(apiTask), false);
  assert.equal(await completeTask(apiTask), null);
  idx = await readIndex();
  assert.equal(idx.tasks.some((t) => t.id === apiTask.id), false);
  assert.equal(listStoredTasks('alice').some((t) => t.id === apiTask.id), false);

  /* ---------- 7. 重启恢复：进行中 -> failed，已完成结果仍可读 ---------- */
  const runningTask = {
    id: randomUUID(),
    userId: 'alice',
    kind: 'text2image',
    status: 'running',
    stage: '第 1/1 张 · 生成中',
    progress: 37,
    error: null,
    provider: 'openai',
    createdAt: BASE + 800,
    startedAt: BASE + 850,
    source: 'ui',
    params: { prompt: '重启前进行中的任务', ratio: '1:1', count: 1, strength: 0.5 },
    items: [],
  };
  assert.equal(recordTask(runningTask), true);
  // 模拟中途残留的结果目录与无主目录
  await mkdir(path.join(resultsDir, runningTask.id), { recursive: true });
  await writeFile(path.join(resultsDir, runningTask.id, '0.json'), '{"half":true}', 'utf8');
  const strayDir = path.join(resultsDir, randomUUID());
  await mkdir(strayDir, { recursive: true });

  const restart = initTaskStore(root, { ttlMs: TTL, now: BASE + 10_000 });
  assert.equal(restart.loaded, 3);
  assert.equal(restart.recovered, 1, '上次遗留的 running 任务应标为中断');
  assert.equal(restart.removed, 0);

  const recovered = await readTask(runningTask.id, 'alice');
  assert.equal(recovered.status, 'failed');
  assert.equal(recovered.stage, '任务已中断');
  assert.equal(recovered.error, TASK_RECOVERED_ERROR);
  assert.equal(recovered.finishedAt, BASE + 10_000);
  assert.equal(recovered.progress, 37, '保留中断前的进度快照');
  assert.deepEqual(recovered.items, []);
  assert.equal(existsSync(path.join(resultsDir, runningTask.id)), false, '中断任务的结果目录应清理');

  // 已完成任务跨重启仍可读回完整结果与解析参数
  const afterRestart = await readTask(aliceTask.id, 'alice');
  assert.equal(afterRestart.status, 'succeeded');
  assert.deepEqual(afterRestart.items[0], item0);
  assert.deepEqual(afterRestart.items[1], item1);
  assert.equal(afterRestart.resolved.template.name, '头像模板');
  assert.equal((await readTask(bobTask.id, 'bob')).error, '上游返回超时');

  // 恢复后的索引已写回
  idx = await readIndex();
  assert.equal(idx.tasks.find((t) => t.id === runningTask.id).status, 'failed');
  assert.equal(idx.tasks.find((t) => t.id === runningTask.id).error, TASK_RECOVERED_ERROR);

  /* ---------- 8. 过期清理与无主目录清理 ---------- */
  const lateNow = BASE + 10_000 + TTL + 1;
  const removed = pruneTaskStore(lateNow);
  assert.equal(removed, 3, '超过 TTL 的 3 条任务都应清理');
  assert.equal(await readTask(aliceTask.id, 'alice'), null);
  assert.equal(await readTask(bobTask.id, 'bob'), null);
  assert.equal(existsSync(path.join(resultsDir, aliceTask.id)), false);
  assert.equal(existsSync(path.join(resultsDir, bobTask.id)), false);
  assert.equal(existsSync(strayDir), false, '无主结果目录应清理');
  idx = await readIndex();
  assert.deepEqual(idx.tasks, []);
  assert.deepEqual(listStoredTasks('alice'), []);

  /* ---------- 9. TTL 边界：未超时保留、超时删除 ---------- */
  const fresh = {
    id: randomUUID(),
    userId: 'alice',
    kind: 'text2image',
    status: 'succeeded',
    stage: '完成',
    progress: 100,
    provider: 'openai',
    createdAt: BASE + 100_000,
    finishedAt: BASE + 100_500,
    source: 'ui',
    params: { prompt: '新任务' },
    items: [{ dataUrl: 'data:image/png;base64,AAAA', mime: 'image/png', width: 64, height: 64 }],
  };
  await completeTask(fresh);
  assert.equal(pruneTaskStore(BASE + 100_500 + TTL), 0, '恰好等于 TTL 时不应删除');
  assert.equal((await readTask(fresh.id, 'alice')).items.length, 1);
  assert.equal(pruneTaskStore(BASE + 100_500 + TTL + 1), 1, '超过 TTL 后删除');
  assert.equal(await readTask(fresh.id, 'alice'), null);

  /* ---------- 10. 索引损坏时容错 ---------- */
  const badRoot = await mkdtemp(path.join(os.tmpdir(), 'tatum-taskstore-bad-'));
  await mkdir(path.join(badRoot, 'data', 'tasks'), { recursive: true });
  await writeFile(path.join(badRoot, 'data', 'tasks', 'index.json'), '{not json', 'utf8');
  const badInit = initTaskStore(badRoot, { ttlMs: TTL, now: BASE });
  assert.deepEqual(badInit, { loaded: 0, recovered: 0, removed: 0 });
  assert.deepEqual(listStoredTasks('alice'), []);
  closeTaskStore();
  await rm(badRoot, { recursive: true, force: true });

  // 默认 TTL 为 24 小时
  assert.equal(TASK_STORE_TTL_MS, 24 * 60 * 60 * 1000);

  console.log('taskstore tests passed');
} finally {
  closeTaskStore();
  await rm(root, { recursive: true, force: true });
}
