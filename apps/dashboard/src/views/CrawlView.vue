<script setup lang="ts">
import { onActivated, onDeactivated, onMounted, onUnmounted, ref } from 'vue';
import { api, formatTime, type Job } from '../api';
import { statusClass } from '../status';
import ErrorBox from './ErrorBox.vue';

const seeds = ref('');
const maxPages = ref(20);
const maxDepth = ref(2);
const sameSite = ref(true);
const useSitemaps = ref(true);
const index = ref(true);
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
    jobs.value = (await api<{ jobs: Job[] }>('GET', '/v1/jobs')).jobs.filter((j) => j.type === 'crawl');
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

async function startCrawl(): Promise<void> {
  const list = seeds.value
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!list.length) return;
  submitting.value = true;
  formError.value = null;
  try {
    const job = await api<Job>('POST', '/v1/crawl', {
      seeds: list,
      maxPages: maxPages.value,
      maxDepth: maxDepth.value,
      sameSite: sameSite.value,
      useSitemaps: useSitemaps.value,
      index: index.value,
    });
    selected.value = job.id;
    seeds.value = '';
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
    <h1 class="text-xl font-semibold">Crawl</h1>
    <div class="card space-y-4">
      <h2 class="font-semibold">Start a crawl</h2>
      <ErrorBox :error="formError" />
      <label class="block">
        <span class="label">Seed URLs (one per line or space separated)</span>
        <textarea v-model="seeds" rows="3" class="input font-mono text-sm" placeholder="https://docs.example.com/"></textarea>
      </label>
      <div class="grid gap-4 md:grid-cols-3">
        <label class="block"><span class="label">Max pages</span><input v-model.number="maxPages" type="number" min="1" class="input" /></label>
        <label class="block"><span class="label">Max depth</span><input v-model.number="maxDepth" type="number" min="0" class="input" /></label>
        <label class="block"><span class="label">Index results</span><input v-model="index" type="checkbox" class="mt-1" /></label>
      </div>
      <div class="flex flex-wrap gap-4 text-sm">
        <label class="flex items-center gap-2"><input v-model="sameSite" type="checkbox" /> Same-site only</label>
        <label class="flex items-center gap-2"><input v-model="useSitemaps" type="checkbox" /> Use sitemaps</label>
      </div>
      <button class="btn" :disabled="submitting" @click="startCrawl">{{ submitting ? 'Starting…' : 'Start crawl' }}</button>
    </div>

    <div class="card">
      <h2 class="mb-3 font-semibold">Crawl jobs</h2>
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
      <p v-else class="text-sm text-slate-500">No crawl jobs yet.</p>
    </div>
  </section>
</template>
