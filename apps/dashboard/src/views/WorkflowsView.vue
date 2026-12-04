<script setup lang="ts">
import { onActivated, onDeactivated, onMounted, onUnmounted, ref } from 'vue';
import { api, formatTime, type Job } from '../api';
import { statusClass } from '../status';
import ErrorBox from './ErrorBox.vue';

const mode = ref<'id' | 'definition'>('id');
const workflowId = ref('');
const definition = ref('');
const inputsText = ref('{}');
const submitting = ref(false);
const formError = ref<string | null>(null);
const jobs = ref<Job[]>([]);
const error = ref<string | null>(null);
const selected = ref<string | null>(null);
let timer: ReturnType<typeof setTimeout> | undefined;
let alive = false;

const selectedJob = () => jobs.value.find((j) => j.id === selected.value) ?? null;

async function load(): Promise<void> {
  try {
    jobs.value = (await api<{ jobs: Job[] }>('GET', '/v1/jobs')).jobs.filter((j) => j.type === 'workflow');
    error.value = null;
  } catch (e) {
    error.value = (e as Error).message;
  }
}
async function poll(): Promise<void> {
  if (!alive) return;
  await load();
  const active = jobs.value.some((j) => j.status === 'queued' || j.status === 'running');
  timer = setTimeout(() => void poll(), active ? 1500 : 10_000);
}
function start(): void {
  if (alive) return;
  alive = true;
  void poll();
}
function stop(): void {
  alive = false;
  if (timer) clearTimeout(timer);
}
onMounted(start);
onActivated(start);
onDeactivated(stop);
onUnmounted(stop);

async function run(): Promise<void> {
  formError.value = null;
  let inputs: Record<string, unknown> = {};
  try {
    inputs = inputsText.value.trim() ? (JSON.parse(inputsText.value) as Record<string, unknown>) : {};
  } catch {
    formError.value = 'Inputs must be a JSON object.';
    return;
  }
  const body = mode.value === 'id' ? { id: workflowId.value.trim(), inputs } : { definition: definition.value.trim(), inputs };
  if (mode.value === 'id' && !body.id) {
    formError.value = 'Enter a workflow id.';
    return;
  }
  if (mode.value === 'definition' && !body.definition) {
    formError.value = 'Enter a workflow definition.';
    return;
  }
  submitting.value = true;
  try {
    const job = await api<Job>('POST', '/v1/workflows/run', body);
    selected.value = job.id;
    stop();
    start();
  } catch (e) {
    formError.value = (e as Error).message;
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <section class="space-y-5">
    <h1 class="text-xl font-semibold">Workflows</h1>
    <div class="card space-y-4">
      <h2 class="font-semibold">Run a workflow</h2>
      <ErrorBox :error="formError" />
      <div class="flex gap-2">
        <button class="btn-secondary" :class="mode === 'id' ? 'border-teal-700 text-teal-800' : ''" @click="mode = 'id'">By id</button>
        <button class="btn-secondary" :class="mode === 'definition' ? 'border-teal-700 text-teal-800' : ''" @click="mode = 'definition'">Definition</button>
      </div>
      <label v-if="mode === 'id'" class="block">
        <span class="label">Workflow id</span>
        <input v-model="workflowId" class="input font-mono text-sm" placeholder="my-workflow" />
      </label>
      <label v-else class="block">
        <span class="label">Workflow definition (JSON)</span>
        <textarea v-model="definition" rows="6" class="input font-mono text-sm"></textarea>
      </label>
      <label class="block">
        <span class="label">Inputs (JSON object)</span>
        <textarea v-model="inputsText" rows="2" class="input font-mono text-sm">{}</textarea>
      </label>
      <button class="btn" :disabled="submitting" @click="run">{{ submitting ? 'Running…' : 'Run workflow' }}</button>
    </div>

    <div class="card">
      <h2 class="mb-3 font-semibold">Workflow jobs</h2>
      <ErrorBox :error="error" />
      <ul v-if="jobs.length" class="divide-y divide-slate-100 text-sm">
        <li v-for="j in jobs.slice(0, 20)" :key="j.id" class="py-2">
          <button class="flex w-full items-center justify-between gap-2 text-left" @click="selected = selected === j.id ? null : j.id">
            <span class="font-mono text-xs">{{ j.id }}</span>
            <span class="badge text-xs" :class="statusClass(j.status)">{{ j.status }}</span>
            <span class="text-xs text-slate-500">{{ formatTime(j.createdAt) }}</span>
          </button>
          <div v-if="selected === j.id" class="mt-2 ml-2 rounded-lg bg-slate-50 p-3 text-xs">
            <div v-if="j.progress" class="font-mono">{{ JSON.stringify(j.progress) }}</div>
            <div v-if="j.error" class="text-rose-700">{{ j.error.message }}</div>
            <div v-if="j.finishedAt" class="text-slate-500">Finished {{ formatTime(j.finishedAt) }}</div>
          </div>
        </li>
      </ul>
      <p v-else class="text-sm text-slate-500">No workflow jobs yet.</p>
    </div>
  </section>
</template>
