<script setup lang="ts">
import { onActivated, onDeactivated, onMounted, onUnmounted, ref } from 'vue';
import { api, formatMs, formatTime, type Health } from '../api';
import { statusClass } from '../status';
import ErrorBox from './ErrorBox.vue';

const health = ref<Health | null>(null);
const error = ref<string | null>(null);
const updatedAt = ref<string | null>(null);
let timer: ReturnType<typeof setInterval> | undefined;

async function load(): Promise<void> {
  try {
    health.value = await api<Health>('GET', '/health');
    error.value = null;
    updatedAt.value = new Date().toISOString();
  } catch (e) {
    error.value = (e as Error).message;
  }
}
function start(): void {
  stop();
  void load();
  timer = setInterval(() => void load(), 10_000);
}
function stop(): void {
  if (timer) clearInterval(timer);
  timer = undefined;
}
onMounted(start);
onActivated(start);
onDeactivated(stop);
onUnmounted(stop);
</script>

<template>
  <section class="space-y-5">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h1 class="text-xl font-semibold">Health</h1>
      <div class="flex items-center gap-3 text-xs text-slate-500">
        <span v-if="updatedAt">Updated {{ formatTime(updatedAt) }} · refreshes every 10 s</span>
        <button class="btn-secondary" @click="load">Refresh</button>
      </div>
    </div>
    <ErrorBox :error="error" />
    <div v-if="health" class="card">
      <div class="flex flex-wrap items-center gap-3">
        <span class="badge text-sm" :class="statusClass(health.status)" data-testid="health-status">{{ health.status }}</span>
        <span class="text-sm text-slate-600">v{{ health.version }}</span>
        <span class="text-sm text-slate-500">Uptime {{ formatMs(health.uptimeMs) }}</span>
      </div>
    </div>
    <div v-if="health?.checks" class="grid gap-4 md:grid-cols-2">
      <div v-if="health.checks.engines" class="card">
        <h2 class="mb-3 font-semibold">Browser engines</h2>
        <ul class="divide-y divide-slate-100 text-sm">
          <li v-for="e in health.checks.engines" :key="e.engine" class="flex justify-between gap-2 py-1.5">
            <span class="font-medium">{{ e.engine }}</span>
            <span class="text-xs text-slate-500">{{ e.source }} · {{ e.executablePath ?? 'default' }}</span>
          </li>
        </ul>
      </div>
      <div v-if="health.checks.sessions" class="card">
        <h2 class="mb-3 font-semibold">Sessions</h2>
        <p class="text-sm text-slate-600">
          <strong class="tabular-nums">{{ health.checks.sessions.active }}</strong> active session(s)
        </p>
      </div>
      <div v-if="health.checks.index" class="card">
        <h2 class="mb-3 font-semibold">Search index</h2>
        <p v-if="'error' in health.checks.index" class="text-sm text-rose-700">{{ health.checks.index.error }}</p>
        <p v-else class="text-sm text-slate-600">Index is reachable. See the <a class="link" href="#/index">Index</a> section for details.</p>
      </div>
      <div v-if="health.checks.sources" class="card">
        <h2 class="mb-3 font-semibold">Search sources</h2>
        <ul class="divide-y divide-slate-100 text-sm">
          <li v-for="s in health.checks.sources" :key="s.name" class="flex justify-between gap-2 py-1.5">
            <span class="font-medium">{{ s.name }}</span>
            <span class="text-xs text-slate-500">{{ s.type }}</span>
          </li>
          <li v-if="!health.checks.sources.length" class="text-slate-500">No external sources configured.</li>
        </ul>
      </div>
    </div>
  </section>
</template>
