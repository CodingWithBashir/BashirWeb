<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { api, formatTime, type Info, type Session } from '../api';
import { statusClass } from '../status';
import ErrorBox from './ErrorBox.vue';

const props = defineProps<{ info: Info }>();

const sessionId = ref(new URLSearchParams(location.search).get('session') ?? '');
const session = ref<Session | null>(null);
const error = ref<string | null>(null);
const actionError = ref<string | null>(null);
const actionResult = ref<string | null>(null);
const actionName = ref('goto');
const actionArgs = ref('{}');

const actions = computed(() => props.info.pageActions);

async function load(): Promise<void> {
  if (!sessionId.value) return;
  try {
    session.value = await api<Session>('GET', `/v1/sessions/${encodeURIComponent(sessionId.value)}`);
    error.value = null;
  } catch (e) {
    error.value = (e as Error).message;
    session.value = null;
  }
}
watch(sessionId, load);
onMounted(load);

async function runAction(): Promise<void> {
  const current = session.value;
  const page = current?.pages[0];
  if (!current || !page) return;
  actionError.value = null;
  actionResult.value = null;
  let args: Record<string, unknown> = {};
  try {
    args = actionArgs.value.trim() ? (JSON.parse(actionArgs.value) as Record<string, unknown>) : {};
  } catch {
    actionError.value = 'Action args must be a JSON object.';
    return;
  }
  try {
    const res = await api<{ result: unknown }>('POST', `/v1/sessions/${encodeURIComponent(current.id)}/pages/${encodeURIComponent(page.id)}/actions`, {
      action: actionName.value,
      args,
    });
    actionResult.value = JSON.stringify(res.result, null, 2);
    await load();
  } catch (e) {
    actionError.value = (e as Error).message;
  }
}

async function destroy(): Promise<void> {
  if (!session.value) return;
  try {
    await api('DELETE', `/v1/sessions/${encodeURIComponent(session.value.id)}`);
    session.value = null;
  } catch (e) {
    error.value = (e as Error).message;
  }
}
</script>

<template>
  <section class="space-y-5">
    <h1 class="text-xl font-semibold">Session detail</h1>
    <div class="card space-y-3">
      <label class="block">
        <span class="label">Session id</span>
        <input v-model="sessionId" class="input font-mono text-sm" placeholder="sess_…" />
      </label>
      <ErrorBox :error="error" />
    </div>
    <div v-if="session" class="grid gap-4 md:grid-cols-2">
      <div class="card">
        <h2 class="mb-3 font-semibold">Session</h2>
        <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
          <dt class="text-slate-500">Id</dt>
          <dd class="font-mono text-xs">{{ session.id }}</dd>
          <dt class="text-slate-500">Name</dt>
          <dd>{{ session.name }}</dd>
          <dt class="text-slate-500">Status</dt>
          <dd>
            <span class="badge text-xs" :class="statusClass(session.status)">{{ session.status }}</span>
          </dd>
          <dt class="text-slate-500">Created</dt>
          <dd>{{ formatTime(session.createdAt) }}</dd>
          <dt class="text-slate-500">Last activity</dt>
          <dd>{{ formatTime(session.lastActivityAt) }}</dd>
          <dt class="text-slate-500">Expires</dt>
          <dd>{{ formatTime(session.expiresAt) }}</dd>
          <dt class="text-slate-500">Persisted</dt>
          <dd>{{ session.persisted ? 'yes' : 'no' }}</dd>
        </dl>
        <button class="btn-secondary mt-3" @click="destroy">Destroy session</button>
      </div>
      <div class="card">
        <h2 class="mb-3 font-semibold">Pages</h2>
        <ul v-if="session.pages.length" class="divide-y divide-slate-100 text-sm">
          <li v-for="p in session.pages" :key="p.id" class="flex items-center justify-between gap-2 py-1.5">
            <span class="font-mono text-xs">{{ p.id }}</span>
            <a class="truncate link" :href="p.url" target="_blank" rel="noreferrer">{{ p.url }}</a>
          </li>
        </ul>
        <p v-else class="text-sm text-slate-500">No pages in this session.</p>
      </div>
    </div>
    <div v-if="session && session.pages.length" class="card space-y-3">
      <h2 class="font-semibold">Run a page action</h2>
      <ErrorBox :error="actionError" />
      <div class="grid gap-4 md:grid-cols-2">
        <label class="block">
          <span class="label">Action</span>
          <select v-model="actionName" class="input">
            <option v-for="a in actions" :key="a" :value="a">{{ a }}</option>
          </select>
        </label>
        <label class="block">
          <span class="label">Args (JSON object)</span>
          <textarea v-model="actionArgs" rows="2" class="input font-mono text-sm">{}</textarea>
        </label>
      </div>
      <div>
        <button class="btn" @click="runAction">Run action</button>
      </div>
      <pre v-if="actionResult" class="overflow-auto rounded-lg bg-slate-50 p-3 font-mono text-xs" data-testid="action-result">{{ actionResult }}</pre>
    </div>
  </section>
</template>
