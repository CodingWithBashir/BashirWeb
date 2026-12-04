<script setup lang="ts">
import { onActivated, onDeactivated, onMounted, onUnmounted, ref } from 'vue';
import { api, formatTime, type IndexStats } from '../api';
import ErrorBox from './ErrorBox.vue';

const stats = ref<IndexStats | null>(null);
const error = ref<string | null>(null);
const updatedAt = ref<string | null>(null);
let timer: ReturnType<typeof setInterval> | undefined;

async function load(): Promise<void> {
  try {
    stats.value = await api<IndexStats>('GET', '/v1/index/stats');
    error.value = null;
    updatedAt.value = new Date().toISOString();
  } catch (e) {
    error.value = (e as Error).message;
  }
}
function start(): void {
  stop();
  void load();
  timer = setInterval(() => void load(), 15_000);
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
      <h1 class="text-xl font-semibold">Search index</h1>
      <div class="flex items-center gap-3 text-xs text-slate-500">
        <span v-if="updatedAt">Updated {{ formatTime(updatedAt) }} · refreshes every 15 s</span>
        <button class="btn-secondary" @click="load">Refresh</button>
      </div>
    </div>
    <ErrorBox :error="error" />
    <div v-if="stats" class="grid grid-cols-2 gap-4 md:grid-cols-4">
      <div class="card">
        <div class="label">Documents</div>
        <div class="text-2xl font-semibold tabular-nums" data-testid="index-documents">{{ stats.documents }}</div>
      </div>
      <div class="card">
        <div class="label">Duplicates</div>
        <div class="text-2xl font-semibold tabular-nums">{{ stats.duplicates }}</div>
      </div>
      <div class="card">
        <div class="label">Domains</div>
        <div class="text-2xl font-semibold tabular-nums">{{ stats.domains }}</div>
      </div>
      <div class="card">
        <div class="label">Backend</div>
        <div class="text-2xl font-semibold">{{ stats.backend }}</div>
      </div>
    </div>
    <div v-if="stats" class="card">
      <h2 class="mb-3 font-semibold">Details</h2>
      <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
        <dt class="text-slate-500">Location</dt>
        <dd class="truncate font-mono text-xs leading-5" :title="stats.path">{{ stats.path }}</dd>
        <dt class="text-slate-500">Last indexed</dt>
        <dd>{{ formatTime(stats.lastIndexedAt) }}</dd>
      </dl>
      <h3 v-if="stats.topDomains.length" class="label mt-4">Top domains</h3>
      <ul v-if="stats.topDomains.length" class="divide-y divide-slate-100 text-sm">
        <li v-for="d in stats.topDomains" :key="d.domain" class="flex justify-between py-1.5">
          <span class="truncate">{{ d.domain }}</span><span class="tabular-nums text-slate-600">{{ d.documents }}</span>
        </li>
      </ul>
      <p v-else class="mt-3 text-sm text-slate-500">The index is empty. Start a crawl under <a class="link" href="#/crawl">Crawl</a>.</p>
    </div>
  </section>
</template>
