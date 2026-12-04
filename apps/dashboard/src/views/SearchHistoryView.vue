<script setup lang="ts">
import { onActivated, onDeactivated, onMounted, onUnmounted, ref } from 'vue';
import { api, formatTime } from '../api';
import ErrorBox from './ErrorBox.vue';

interface HistoryEntry {
  query: string;
  mode: string;
  resultCount: number;
  createdAt: string;
}

const entries = ref<HistoryEntry[]>([]);
const error = ref<string | null>(null);
let timer: ReturnType<typeof setInterval> | undefined;

async function load(): Promise<void> {
  try {
    entries.value = await api<HistoryEntry[]>('GET', '/v1/search/history?limit=50');
    error.value = null;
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
      <h1 class="text-xl font-semibold">Search history</h1>
      <button class="btn-secondary" @click="load">Refresh</button>
    </div>
    <ErrorBox :error="error" />
    <div class="card">
      <ul v-if="entries.length" class="divide-y divide-slate-100 text-sm">
        <li v-for="(e, i) in entries" :key="i" class="flex items-center justify-between gap-2 py-2">
          <span class="font-medium">{{ e.query }}</span>
          <span class="badge text-xs bg-slate-100 text-slate-700">{{ e.mode }}</span>
          <span class="tabular-nums text-xs text-slate-500">{{ e.resultCount }} results</span>
          <span class="text-xs text-slate-500">{{ formatTime(e.createdAt) }}</span>
        </li>
      </ul>
      <p v-else class="text-sm text-slate-500">No searches yet. Run a search under <a class="link" href="#/search">Search</a>.</p>
    </div>
  </section>
</template>
