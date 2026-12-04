<script setup lang="ts">
import { onActivated, onDeactivated, onMounted, onUnmounted, ref } from 'vue';
import { api, formatTime, type Session } from '../api';
import ErrorBox from './ErrorBox.vue';

const sessions = ref<Session[]>([]);
const error = ref<string | null>(null);
const actionError = ref<string | null>(null);
let timer: ReturnType<typeof setInterval> | undefined;

interface PageRow {
  sessionId: string;
  sessionName: string;
  pageId: string;
  url: string;
}

const pages = ref<PageRow[]>([]);

async function load(): Promise<void> {
  try {
    sessions.value = (await api<{ sessions: Session[] }>('GET', '/v1/sessions')).sessions;
    const rows: PageRow[] = [];
    for (const s of sessions.value) for (const p of s.pages) rows.push({ sessionId: s.id, sessionName: s.name, pageId: p.id, url: p.url });
    pages.value = rows;
    error.value = null;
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

async function closePage(sessionId: string, pageId: string): Promise<void> {
  actionError.value = null;
  try {
    await api('DELETE', `/v1/sessions/${encodeURIComponent(sessionId)}/pages/${encodeURIComponent(pageId)}`);
    await load();
  } catch (e) {
    actionError.value = (e as Error).message;
  }
}
</script>

<template>
  <section class="space-y-5">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h1 class="text-xl font-semibold">Pages</h1>
      <button class="btn-secondary" @click="load">Refresh</button>
    </div>
    <ErrorBox :error="error" />
    <ErrorBox :error="actionError" />
    <div class="card">
      <h2 class="mb-3 font-semibold">Open pages ({{ pages.length }})</h2>
      <ul v-if="pages.length" class="divide-y divide-slate-100 text-sm">
        <li v-for="p in pages" :key="p.sessionId + p.pageId" class="flex items-center justify-between gap-2 py-2">
          <span>
            <span class="badge text-xs bg-slate-100 text-slate-700">{{ p.sessionName }}</span>
            <span class="ml-2 font-mono text-xs">{{ p.pageId }}</span>
            <a class="ml-2 truncate link" :href="p.url" target="_blank" rel="noreferrer">{{ p.url }}</a>
          </span>
          <button class="btn-secondary text-xs" @click="closePage(p.sessionId, p.pageId)">Close</button>
        </li>
      </ul>
      <p v-else class="text-sm text-slate-500">No open pages. Create a session under <a class="link" href="#/sessions">Sessions</a>.</p>
    </div>
  </section>
</template>
