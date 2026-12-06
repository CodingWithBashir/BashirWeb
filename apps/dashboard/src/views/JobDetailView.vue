<script setup lang="ts">
import { computed, onActivated, onDeactivated, onMounted, onUnmounted, ref, watch } from 'vue';
import { api, formatTime, type Job } from '../api';
import { statusClass } from '../status';
import ErrorBox from './ErrorBox.vue';

const props = defineProps<{ info: import('../api').Info }>();

const jobId = ref(new URLSearchParams(location.search).get('job') ?? '');
const job = ref<Job | null>(null);
const error = ref<string | null>(null);
const wsError = ref<string | null>(null);
let ws: WebSocket | null = null;
let pollTimer: ReturnType<typeof setTimeout> | undefined;
let alive = false;

const isActive = computed(() => job.value?.status === 'queued' || job.value?.status === 'running');

async function load(): Promise<void> {
  if (!jobId.value) return;
  try {
    job.value = await api<Job>('GET', `/v1/jobs/${encodeURIComponent(jobId.value)}`);
    error.value = null;
  } catch (e) {
    error.value = (e as Error).message;
  }
}

function connect(): void {
  if (!jobId.value) return;
  // Prefer the live WebSocket stream; fall back to polling if it fails.
  // Tokens are sent via Sec-WebSocket-Protocol (browser WebSocket APIs cannot
  // set custom headers), never via ?token= query parameters.
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const token = sessionStorage.getItem('bashirweb.token');
  const url = `${proto}://${location.host}/v1/ws`;
  const protocols = token ? [`bearer.${token}`] : undefined;
  try {
    ws = new WebSocket(url, protocols);
    ws.onopen = () => ws?.send(JSON.stringify({ type: 'subscribe', jobId: jobId.value }));
    ws.onmessage = (msg) => {
      const frame = JSON.parse(msg.data) as { type: string; event?: Job; error?: { message: string } };
      if (frame.type === 'event' && frame.event && frame.event.id === jobId.value) {
        job.value = frame.event;
        error.value = null;
      } else if (frame.type === 'error') {
        wsError.value = frame.error?.message ?? 'WebSocket error';
      }
    };
    ws.onerror = () => {
      wsError.value = 'Live stream unavailable — falling back to polling.';
    };
    ws.onclose = () => {
      ws = null;
    };
  } catch {
    wsError.value = 'Live stream unavailable — falling back to polling.';
  }
}

async function poll(): Promise<void> {
  if (!alive) return;
  await load();
  timerFn();
}
function timerFn(): void {
  pollTimer = setTimeout(() => void poll(), isActive.value ? 2000 : 10_000);
}
function start(): void {
  if (alive) return;
  alive = true;
  void load();
  connect();
  timerFn();
}
function stop(): void {
  alive = false;
  if (pollTimer) clearTimeout(pollTimer);
  if (ws) ws.close();
  ws = null;
}
onMounted(start);
onActivated(start);
onDeactivated(stop);
onUnmounted(stop);
watch(jobId, (id) => {
  if (id) {
    stop();
    start();
  }
});
</script>

<template>
  <section class="space-y-5">
    <h1 class="text-xl font-semibold">Job detail</h1>
    <div class="card space-y-3">
      <label class="block">
        <span class="label">Job id</span>
        <input v-model="jobId" class="input font-mono text-sm" placeholder="job_…" />
      </label>
      <ErrorBox :error="error" />
      <ErrorBox :error="wsError" />
    </div>
    <div v-if="job" class="grid gap-4 md:grid-cols-2">
      <div class="card">
        <h2 class="mb-3 font-semibold">Status</h2>
        <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
          <dt class="text-slate-500">Id</dt>
          <dd class="font-mono text-xs">{{ job.id }}</dd>
          <dt class="text-slate-500">Type</dt>
          <dd>{{ job.type }}</dd>
          <dt class="text-slate-500">Status</dt>
          <dd>
            <span class="badge text-xs" :class="statusClass(job.status)">{{ job.status }}</span>
          </dd>
          <dt class="text-slate-500">Created</dt>
          <dd>{{ formatTime(job.createdAt) }}</dd>
          <dt class="text-slate-500">Started</dt>
          <dd>{{ formatTime(job.startedAt) }}</dd>
          <dt class="text-slate-500">Finished</dt>
          <dd>{{ formatTime(job.finishedAt) }}</dd>
        </dl>
      </div>
      <div class="card">
        <h2 class="mb-3 font-semibold">Progress</h2>
        <pre v-if="job.progress" class="overflow-auto rounded-lg bg-slate-50 p-3 font-mono text-xs" data-testid="job-progress">{{
          JSON.stringify(job.progress, null, 2)
        }}</pre>
        <p v-else class="text-sm text-slate-500">No progress reported yet.</p>
        <h3 v-if="job.error" class="label mt-3">Error</h3>
        <p v-if="job.error" class="text-sm text-rose-700">{{ job.error.message }} ({{ job.error.code }})</p>
        <h3 v-if="job.result !== null" class="label mt-3">Result</h3>
        <pre v-if="job.result !== null" class="mt-1 overflow-auto rounded-lg bg-slate-50 p-3 font-mono text-xs">{{ JSON.stringify(job.result, null, 2) }}</pre>
      </div>
    </div>
  </section>
</template>
