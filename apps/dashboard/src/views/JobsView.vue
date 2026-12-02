<script setup lang="ts">
import { computed, onActivated, onDeactivated, onMounted, onUnmounted, ref } from 'vue';
import { api, formatMs, formatTime, type Info, type Job } from '../api';
import { statusClass } from '../status';
import ErrorBox from './ErrorBox.vue';

defineProps<{ info: Info }>();

const jobs = ref<Job[]>([]);
const error = ref<string | null>(null);
const formError = ref<string | null>(null);
const submitting = ref(false);
const selected = ref<string | null>(null);

const seeds = ref('');
const maxPages = ref(20);
const maxDepth = ref(2);
const sameSite = ref(true);
const useSitemaps = ref(true);

let timer: ReturnType<typeof setTimeout> | undefined;
let alive = false;

const sorted = computed(() => [...jobs.value].sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
const selectedJob = computed(() => jobs.value.find((j) => j.id === selected.value) ?? null);

async function load(): Promise<void> {
  try {
    jobs.value = (await api<{ jobs: Job[] }>('GET', '/v1/jobs')).jobs;
    error.value = null;
  } catch (e) {
    error.value = (e as Error).message;
  }
}

/** Polls every 1.5 s while jobs are active, every 10 s otherwise; stops when the tab is hidden. */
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

async function cancel(id: string): Promise<void> {
  try {
    await api('DELETE', `/v1/jobs/${encodeURIComponent(id)}`);
    await load();
  } catch (e) {
    error.value = (e as Error).message;
  }
}

function num(v: unknown): string {
  return typeof v === 'number' ? String(v) : '—';
}
function summary(job: Job): string {
  const r = (job.status === 'completed' ? job.result : job.progress) as Record<string, unknown> | null;
  if (!r || job.type !== 'crawl') return '';
  return `${num(r['fetched'])} fetched · ${num(r['failed'])} failed · ${num(r['skipped'])} skipped · ${num(r['blocked'])} blocked`;
}
interface CrawlPage {
  url: string;
  depth: number;
  status: number | null;
  outcome: 'fetched' | 'skipped' | 'failed' | 'blocked';
  reason: string | null;
  title: string | null;
}
const pages = computed<CrawlPage[]>(() => {
  const r = selectedJob.value?.result as { pages?: CrawlPage[] } | null | undefined;
  return Array.isArray(r?.pages) ? r.pages : [];
});
</script>

<template>
  <section class="space-y-5">
    <h1 class="text-xl font-semibold">Crawl &amp; jobs</h1>

    <form class="card space-y-4" @submit.prevent="startCrawl">
      <h2 class="font-semibold">Start a crawl</h2>
      <p class="text-sm text-slate-600">
        Pages are fetched by the server (robots.txt is always respected, the network policy applies) and added to the search index.
      </p>
      <label class="block">
        <span class="label">Seed URLs (one per line)</span>
        <textarea v-model="seeds" class="input font-mono" rows="2" name="seeds" placeholder="https://example.com/docs/" required></textarea>
      </label>
      <div class="flex flex-wrap items-end gap-4">
        <label>
          <span class="label">Max pages</span>
          <input v-model.number="maxPages" type="number" min="1" max="10000" class="input w-28" name="maxPages" />
        </label>
        <label>
          <span class="label">Max depth</span>
          <input v-model.number="maxDepth" type="number" min="0" max="20" class="input w-28" name="maxDepth" />
        </label>
        <label class="flex items-center gap-2 pb-2 text-sm"><input v-model="sameSite" type="checkbox" /> same site only</label>
        <label class="flex items-center gap-2 pb-2 text-sm"><input v-model="useSitemaps" type="checkbox" /> use sitemaps</label>
        <button class="btn ml-auto" type="submit" :disabled="submitting">{{ submitting ? 'Starting…' : 'Start crawl' }}</button>
      </div>
      <ErrorBox :error="formError" />
    </form>

    <ErrorBox :error="error" />
    <div class="card overflow-x-auto p-0">
      <table class="w-full text-left text-sm">
        <thead class="border-b border-slate-200 text-xs text-slate-500 uppercase">
          <tr>
            <th class="px-4 py-2 font-medium">Job</th>
            <th class="px-4 py-2 font-medium">Status</th>
            <th class="px-4 py-2 font-medium">Created</th>
            <th class="px-4 py-2 font-medium">Duration</th>
            <th class="px-4 py-2 font-medium">Progress</th>
            <th class="px-4 py-2"></th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="j in sorted"
            :key="j.id"
            class="cursor-pointer border-b border-slate-100 last:border-0 hover:bg-slate-50"
            :class="{ 'bg-teal-50/60': selected === j.id }"
            data-testid="job-row"
            @click="selected = j.id"
          >
            <td class="px-4 py-2">
              <div class="font-medium">{{ j.type }}</div>
              <div class="font-mono text-xs text-slate-500">{{ j.id }}</div>
            </td>
            <td class="px-4 py-2">
              <span class="badge" :class="statusClass(j.status)" data-testid="job-status">{{ j.status }}</span>
            </td>
            <td class="px-4 py-2 whitespace-nowrap">{{ formatTime(j.createdAt) }}</td>
            <td class="px-4 py-2 whitespace-nowrap">
              {{ j.startedAt ? formatMs((j.finishedAt ? Date.parse(j.finishedAt) : Date.now()) - Date.parse(j.startedAt)) : '—' }}
            </td>
            <td class="px-4 py-2 text-xs text-slate-600" data-testid="job-summary">{{ summary(j) || (j.error ? j.error.message : '') }}</td>
            <td class="px-4 py-2 text-right">
              <button v-if="j.status === 'queued' || j.status === 'running'" class="btn-secondary" @click.stop="cancel(j.id)">Cancel</button>
            </td>
          </tr>
          <tr v-if="!jobs.length">
            <td colspan="6" class="px-4 py-6 text-center text-slate-500">No jobs yet for this token.</td>
          </tr>
        </tbody>
      </table>
    </div>

    <div v-if="selectedJob" class="card space-y-3">
      <h2 class="font-semibold">
        Job <span class="font-mono text-sm">{{ selectedJob.id }}</span>
      </h2>
      <ErrorBox :error="selectedJob.error ? `${selectedJob.error.code}: ${selectedJob.error.message}` : null" />
      <ul v-if="pages.length" class="max-h-96 divide-y divide-slate-100 overflow-y-auto text-sm" data-testid="crawl-pages">
        <li v-for="p in pages" :key="p.url" class="flex items-start justify-between gap-4 py-1.5">
          <div class="min-w-0">
            <div class="truncate">{{ p.title || p.url }}</div>
            <div class="truncate text-xs text-slate-500">{{ p.url }}</div>
          </div>
          <span class="shrink-0 text-right text-xs">
            <span class="badge" :class="statusClass(p.outcome === 'fetched' ? 'ok' : p.outcome === 'skipped' ? 'skipped' : 'error')">{{ p.outcome }}</span>
            <span class="ml-1 text-slate-500">{{ p.status ?? '' }}</span>
            <span v-if="p.reason" class="block text-slate-500">{{ p.reason }}</span>
          </span>
        </li>
      </ul>
      <details>
        <summary class="cursor-pointer text-sm text-slate-600">Raw job record</summary>
        <pre class="mt-2 max-h-96 overflow-auto rounded-lg bg-slate-900 p-3 text-xs text-slate-100">{{ JSON.stringify(selectedJob, null, 2) }}</pre>
      </details>
    </div>
  </section>
</template>
