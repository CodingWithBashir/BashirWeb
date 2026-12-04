<script setup lang="ts">
import { onActivated, onDeactivated, onMounted, onUnmounted, ref } from 'vue';
import { api, formatTime, type Health, type Job } from '../api';
import ErrorBox from './ErrorBox.vue';
import Stat from './Stat.vue';

const queue = ref<Record<string, number> | null>(null);
const jobs = ref<Job[]>([]);
const error = ref<string | null>(null);
const updatedAt = ref<string | null>(null);
let timer: ReturnType<typeof setInterval> | undefined;

async function load(): Promise<void> {
  try {
    const [h, j] = await Promise.all([api<Health>('GET', '/health'), api<{ jobs: Job[] }>('GET', '/v1/jobs')]);
    queue.value = h.queue ?? null;
    jobs.value = j.jobs;
    error.value = null;
    updatedAt.value = new Date().toISOString();
  } catch (e) {
    error.value = (e as Error).message;
  }
}
function start(): void {
  stop();
  void load();
  timer = setInterval(() => void load(), 5_000);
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
      <h1 class="text-xl font-semibold">Job queue</h1>
      <div class="flex items-center gap-3 text-xs text-slate-500">
        <span v-if="updatedAt">Updated {{ formatTime(updatedAt) }} · refreshes every 5 s</span>
        <button class="btn-secondary" @click="load">Refresh</button>
      </div>
    </div>
    <ErrorBox :error="error" />
    <div v-if="queue" class="grid grid-cols-2 gap-4 md:grid-cols-4">
      <Stat label="Running" :value="queue['running'] ?? 0" />
      <Stat label="Queued" :value="queue['queued'] ?? 0" />
      <Stat label="Total" :value="queue['total'] ?? 0" />
      <Stat label="Concurrency" :value="queue['concurrency'] ?? 0" />
    </div>
    <div class="card">
      <h2 class="mb-3 font-semibold">Recent jobs</h2>
      <ul v-if="jobs.length" class="divide-y divide-slate-100 text-sm">
        <li v-for="j in jobs.slice(0, 20)" :key="j.id" class="flex items-center justify-between gap-2 py-1.5">
          <span class="font-mono text-xs">{{ j.id }}</span>
          <span class="badge text-xs" :class="`bg-slate-100 text-slate-700`">{{ j.type }}</span>
          <span class="text-xs text-slate-500">{{ formatTime(j.createdAt) }}</span>
        </li>
      </ul>
      <p v-else class="text-sm text-slate-500">No jobs have been run. Start a crawl under <a class="link" href="#/crawl">Crawl</a>.</p>
    </div>
  </section>
</template>
