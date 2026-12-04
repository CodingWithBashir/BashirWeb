<script setup lang="ts">
import { computed, onActivated, onDeactivated, onMounted, onUnmounted, ref } from 'vue';
import { api, formatTime, type Job, type Session } from '../api';
import { statusClass } from '../status';
import ErrorBox from './ErrorBox.vue';

interface ActivityItem {
  kind: 'job' | 'session' | 'search';
  id: string;
  label: string;
  status: string;
  at: string;
}

const jobs = ref<Job[]>([]);
const sessions = ref<Session[]>([]);
const error = ref<string | null>(null);
let timer: ReturnType<typeof setInterval> | undefined;

const items = computed<ActivityItem[]>(() => {
  const jobItems: ActivityItem[] = jobs.value.map((j) => ({ kind: 'job', id: j.id, label: `${j.type} · ${j.id}`, status: j.status, at: j.createdAt }));
  const sessionItems: ActivityItem[] = sessions.value.map((s) => ({
    kind: 'session',
    id: s.id,
    label: `${s.name} · ${s.id}`,
    status: s.status,
    at: s.createdAt,
  }));
  return [...jobItems, ...sessionItems].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 50);
});

async function load(): Promise<void> {
  try {
    const [j, s] = await Promise.all([api<{ jobs: Job[] }>('GET', '/v1/jobs'), api<{ sessions: Session[] }>('GET', '/v1/sessions')]);
    jobs.value = j.jobs;
    sessions.value = s.sessions;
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
</script>

<template>
  <section class="space-y-5">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h1 class="text-xl font-semibold">Activity</h1>
      <button class="btn-secondary" @click="load">Refresh</button>
    </div>
    <ErrorBox :error="error" />
    <div class="card">
      <h2 class="mb-3 font-semibold">Recent activity</h2>
      <ul v-if="items.length" class="divide-y divide-slate-100 text-sm">
        <li v-for="item in items" :key="item.kind + item.id" class="flex items-center justify-between gap-2 py-2">
          <span>
            <span class="badge text-xs" :class="item.kind === 'job' ? 'bg-sky-100 text-sky-800' : 'bg-violet-100 text-violet-800'">{{ item.kind }}</span>
            <span class="ml-2 text-xs">{{ item.label }}</span>
          </span>
          <span class="flex items-center gap-2">
            <span class="badge text-xs" :class="statusClass(item.status)">{{ item.status }}</span>
            <span class="text-xs text-slate-500">{{ formatTime(item.at) }}</span>
          </span>
        </li>
      </ul>
      <p v-else class="text-sm text-slate-500">No activity yet.</p>
    </div>
  </section>
</template>
