<script setup lang="ts">
import { onActivated, onMounted, ref } from 'vue';
import { api, formatTime, type Info, type Session } from '../api';
import { statusClass } from '../status';
import ErrorBox from './ErrorBox.vue';

defineProps<{ info: Info }>();

const sessions = ref<Session[]>([]);
const error = ref<string | null>(null);
const loading = ref(false);
const confirming = ref<string | null>(null);

async function load(): Promise<void> {
  loading.value = true;
  try {
    sessions.value = (await api<{ sessions: Session[] }>('GET', '/v1/sessions')).sessions;
    error.value = null;
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}

async function destroy(id: string): Promise<void> {
  confirming.value = null;
  try {
    await api('DELETE', `/v1/sessions/${encodeURIComponent(id)}`);
    await load();
  } catch (e) {
    error.value = (e as Error).message;
  }
}

onMounted(load);
onActivated(load);
</script>

<template>
  <section class="space-y-5">
    <div class="flex items-center justify-between">
      <h1 class="text-xl font-semibold">Browser sessions</h1>
      <button class="btn-secondary" :disabled="loading" @click="load">Refresh</button>
    </div>
    <p class="text-sm text-slate-600">Sessions created through the API or SDK with this token. Each one is an isolated browser context.</p>
    <ErrorBox :error="error" />
    <div class="card overflow-x-auto p-0">
      <table class="w-full text-left text-sm">
        <thead class="border-b border-slate-200 text-xs text-slate-500 uppercase">
          <tr>
            <th class="px-4 py-2 font-medium">Session</th>
            <th class="px-4 py-2 font-medium">Status</th>
            <th class="px-4 py-2 font-medium">Pages</th>
            <th class="px-4 py-2 font-medium">Last activity</th>
            <th class="px-4 py-2 font-medium">Expires</th>
            <th class="px-4 py-2"></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="s in sessions" :key="s.id" class="border-b border-slate-100 align-top last:border-0" data-testid="session-row">
            <td class="px-4 py-2">
              <div class="font-medium">{{ s.name }}</div>
              <div class="font-mono text-xs text-slate-500">{{ s.id }}</div>
            </td>
            <td class="px-4 py-2">
              <span class="badge" :class="statusClass(s.status)">{{ s.status }}</span>
              <span v-if="s.persisted" class="ml-1 text-xs text-slate-500">persisted</span>
            </td>
            <td class="px-4 py-2">
              <ul class="space-y-0.5">
                <li v-for="p in s.pages" :key="p.id" class="max-w-xs truncate text-xs" :title="p.url">{{ p.url }}</li>
                <li v-if="!s.pages.length" class="text-xs text-slate-400">none</li>
              </ul>
            </td>
            <td class="px-4 py-2 whitespace-nowrap">{{ formatTime(s.lastActivityAt) }}</td>
            <td class="px-4 py-2 whitespace-nowrap">{{ formatTime(s.expiresAt) }}</td>
            <td class="px-4 py-2 text-right whitespace-nowrap">
              <template v-if="confirming === s.id">
                <button class="btn-secondary border-rose-300 text-rose-700" @click="destroy(s.id)">Confirm</button>
                <button class="btn-secondary ml-1" @click="confirming = null">Keep</button>
              </template>
              <button v-else class="btn-secondary" @click="confirming = s.id">Close</button>
            </td>
          </tr>
          <tr v-if="!sessions.length">
            <td colspan="6" class="px-4 py-6 text-center text-slate-500">No sessions for this token.</td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>
