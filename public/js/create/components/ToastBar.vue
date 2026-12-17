<!-- 底部提示条 -->
<script setup>
import { state } from '../state.js';
</script>

<template>
  <div
    class="toast"
    :class="{ show: state.toast.show, error: state.toast.type === 'error', ok: state.toast.type === 'ok' }"
    role="status"
    aria-live="polite"
  >{{ state.toast.text }}</div>
</template>
