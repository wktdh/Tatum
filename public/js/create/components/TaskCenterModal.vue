<!-- 最近任务弹窗：读取服务端 data/tasks/ 记录，支持刷新后续看与一键把结果载入画布 -->
<script setup>
import {
  state,
  closeTaskCenter,
  refreshTaskCenter,
  followTaskFromCenter,
  taskKindLabel,
  taskStatusLabel,
  taskTimeLabel,
} from '../state.js';

function promptOf(task) {
  const p = task?.resolved?.prompt || '';
  if (!p) return '（无提示词记录）';
  return p.length > 140 ? `${p.slice(0, 140)}…` : p;
}

function statusClass(status) {
  return `is-${status || 'unknown'}`;
}

function actionLabel(task) {
  if (task.status === 'succeeded') {
    if (state.taskCenter.importing === task.id) return '载入中…';
    return state.taskCenter.imported[task.id] ? '已载入 · 再次载入画布' : '载入画布';
  }
  if (task.status === 'queued' || task.status === 'running') {
    if (state.taskCenter.importing === task.id) return '处理中…';
    return state.taskCenter.activeTaskId === task.id ? '继续跟踪中' : '继续查看';
  }
  return '';
}

function canAct(task) {
  if (state.taskCenter.importing) return false;
  if (task.status === 'succeeded') return true;
  if (task.status === 'queued' || task.status === 'running') {
    return !state.busy && state.taskCenter.activeTaskId !== task.id;
  }
  return false;
}

function act(task) {
  if (!canAct(task)) return;
  followTaskFromCenter(task.id);
}
</script>

<template>
  <div class="modal" :hidden="!state.taskCenter.open">
    <div class="modal-backdrop" @click="closeTaskCenter"></div>
    <div class="modal-card task-modal" role="dialog" aria-modal="true" aria-label="最近任务">
      <header class="modal-head">
        <div>
          <h3>最近任务</h3>
          <p>服务保留最近 24 小时的生成任务；刷新页面或重启服务后仍可继续查看与载入结果</p>
        </div>
        <button class="icon-btn" aria-label="关闭" title="关闭" @click="closeTaskCenter">
          <svg class="ic"><use href="#i-close" /></svg>
        </button>
      </header>

      <div class="modal-body task-body">
        <div class="task-toolbar">
          <span class="task-count">
            {{ state.taskCenter.list.length ? `最近 ${state.taskCenter.list.length} 条任务` : '最近 24 小时' }}
          </span>
          <button
            type="button"
            class="ghost-btn task-refresh"
            :disabled="state.taskCenter.loading"
            title="刷新任务列表"
            @click="refreshTaskCenter()"
          >
            <svg class="ic"><use href="#i-refresh" /></svg>
            <span>{{ state.taskCenter.loading ? '刷新中…' : '刷新' }}</span>
          </button>
        </div>

        <p v-if="state.taskCenter.activeTaskId" class="task-active-note">
          当前页面正在跟踪一个生成任务，完成后会自动落入画布与历史记录。
        </p>

        <p v-if="state.taskCenter.loading && !state.taskCenter.list.length" class="task-empty">正在读取最近任务…</p>

        <div v-else-if="state.taskCenter.error" class="task-error" role="alert">
          <p class="task-error-text">{{ state.taskCenter.error }}</p>
          <button type="button" class="ghost-btn task-action" @click="refreshTaskCenter()">重试</button>
        </div>

        <p v-else-if="!state.taskCenter.list.length" class="task-empty">
          最近 24 小时还没有生成任务。已完成的作品也会保存在右侧历史记录中。
        </p>

        <ul v-else class="task-list">
          <li v-for="task in state.taskCenter.list" :key="task.id" class="task-item" :class="statusClass(task.status)">
            <div class="task-item-head">
              <span class="task-kind">{{ taskKindLabel(task.kind) }}</span>
              <span class="task-status" :class="statusClass(task.status)">
                <span class="task-status-dot" aria-hidden="true"></span>{{ taskStatusLabel(task.status) }}
              </span>
              <span class="task-time">{{ taskTimeLabel(task.createdAt) }}</span>
            </div>
            <p class="task-prompt" :title="task.resolved?.prompt || ''">{{ promptOf(task) }}</p>
            <div class="task-item-meta">
              <span v-if="task.itemCount || task.items?.length">
                {{ task.status === 'succeeded' ? `共 ${task.itemCount || task.items?.length} 个结果` : '结果完成后可见' }}
              </span>
              <span v-if="task.status === 'queued' || task.status === 'running'" class="task-progress-text">
                {{ Math.max(0, Math.min(100, Number(task.progress) || 0)) }}% · {{ task.stage || '处理中' }}
              </span>
              <span v-if="task.status === 'failed' && task.error" class="task-item-error" :title="task.error">
                {{ task.error }}
              </span>
            </div>
            <div v-if="actionLabel(task)" class="task-item-actions">
              <button
                type="button"
                class="ghost-btn task-action"
                :class="{ 'is-primary': task.status === 'succeeded' }"
                :disabled="!canAct(task)"
                @click="act(task)"
              >
                {{ actionLabel(task) }}
              </button>
            </div>
          </li>
        </ul>
      </div>
    </div>
  </div>
</template>
