<script setup lang="ts">
import { onActivated, onDeactivated, onMounted, onUnmounted, ref } from 'vue';
import { api, formatMs, formatTime, type Health, type IndexStats, type Info } from '../api';
import { statusClass } from '../status';
import ErrorBox from './ErrorBox.vue';
import Stat from './Stat.vue';

defineProps<{ info: Info }>();

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

const health = ref<Health | null>(null);
const stats = ref<IndexStats | null>(null);
const error = ref<string | null>(null);
const updatedAt = ref<string | null>(null);
let timer: ReturnType<typeof setInterval> | undefined;

async function load(): Promise<void> {
  try {
    const [h, s] = await Promise.all([api<Health>('GET', '/health'), api<IndexStats>('GET', '/v1/index/stats')]);
    health.value = h;
    stats.value = s;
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
  <section class="space-y-6">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h1 class="text-xl font-semibold">Overview</h1>
      <div class="flex items-center gap-3 text-xs text-slate-500">
        <span v-if="updatedAt">Updated {{ formatTime(updatedAt) }} · refreshes every 10 s</span>
        <button class="btn-secondary" @click="load">Refresh</button>
      </div>
    </div>
    <ErrorBox :error="error" />

    <div v-if="health" class="grid grid-cols-2 gap-4 md:grid-cols-4">
      <div class="card">
        <div class="label">Status</div>
        <span class="badge text-sm" :class="statusClass(health.status)" data-testid="health-status">{{ health.status }}</span>
        <div class="mt-2 text-xs text-slate-500">Uptime {{ formatMs(health.uptimeMs) }}</div>
      </div>
      <Stat label="Active sessions" :value="health.checks?.sessions?.active ?? '—'" />
      <Stat
        label="Indexed documents"
        :value="stats?.documents ?? '—'"
        :hint="stats ? `${plural(stats.duplicates, 'duplicate')} · ${plural(stats.domains, 'domain')}` : undefined"
      />
      <Stat label="Jobs running" :value="health.queue?.['running'] ?? '—'" :hint="health.queue ? `${health.queue['queued'] ?? 0} queued` : undefined" />
    </div>

    <div class="grid gap-4 md:grid-cols-2">
      <div class="card">
        <h2 class="mb-3 font-semibold">Search index</h2>
        <dl v-if="stats" class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
          <dt class="text-slate-500">Backend</dt>
          <dd data-testid="index-backend">{{ stats.backend }}</dd>
          <dt class="text-slate-500">Location</dt>
          <dd class="truncate font-mono text-xs leading-5" :title="stats.path">{{ stats.path }}</dd>
          <dt class="text-slate-500">Last indexed</dt>
          <dd>{{ formatTime(stats.lastIndexedAt) }}</dd>
        </dl>
        <h3 v-if="stats?.topDomains.length" class="label mt-4">Top domains</h3>
        <ul v-if="stats?.topDomains.length" class="divide-y divide-slate-100 text-sm">
          <li v-for="d in stats.topDomains" :key="d.domain" class="flex justify-between py-1.5">
            <span class="truncate">{{ d.domain }}</span><span class="tabular-nums text-slate-600">{{ d.documents }}</span>
          </li>
        </ul>
        <p v-else-if="stats" class="mt-3 text-sm text-slate-500">The index is empty. Start a crawl under “Crawl &amp; jobs”.</p>
      </div>

      <div class="card">
        <h2 class="mb-3 font-semibold">Browsers and search</h2>
        <h3 class="label">Engines</h3>
        <ul class="mb-4 flex flex-wrap gap-2">
          <li v-for="e in info.engines" :key="e.engine" class="badge" :class="e.available ? statusClass('ok') : statusClass('')">
            {{ e.engine }} · {{ e.available ? 'available' : 'not installed' }}
          </li>
        </ul>
        <h3 class="label">Search</h3>
        <p class="mb-1 text-sm">
          Default mode <strong>{{ info.search.mode }}</strong>
        </p>
        <p class="mb-4 text-sm text-slate-600">
          Sources:
          <template v-if="info.search.sources.length">{{ info.search.sources.map((s) => `${s.name} (${s.type})`).join(', ') }}</template>
          <template v-else>none configured (local index only)</template>
        </p>
        <h3 class="label">Limits per token</h3>
        <p class="text-sm text-slate-600">
          {{ info.limits.maxSessionsPerToken }} sessions · {{ info.limits.maxJobsPerToken }} jobs · {{ info.limits.rateLimit.max }} requests per
          {{ formatMs(info.limits.rateLimit.windowMs) }}
        </p>
      </div>
    </div>
  </section>
</template>
