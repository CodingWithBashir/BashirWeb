<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api, formatTime, type Info, type Tool } from '../api';
import ErrorBox from './ErrorBox.vue';

const props = defineProps<{ info: Info }>();

const tools = ref<Tool[]>([]);
const selected = ref<string>('');
const argsText = ref('{}');
const result = ref<string | null>(null);
const error = ref<string | null>(null);
const loading = ref(false);

const current = computed(() => tools.value.find((t) => t.name === selected.value) ?? null);

onMounted(async () => {
  try {
    tools.value = (await api<{ tools: Tool[] }>('GET', '/v1/tools')).tools;
    if (tools.value.length) selected.value = tools.value[0]!.name;
  } catch (e) {
    error.value = (e as Error).message;
  }
});

function pick(name: string): void {
  selected.value = name;
  result.value = null;
  error.value = null;
}

async function call(): Promise<void> {
  if (!selected.value) return;
  loading.value = true;
  error.value = null;
  result.value = null;
  let args: Record<string, unknown> = {};
  try {
    args = argsText.value.trim() ? (JSON.parse(argsText.value) as Record<string, unknown>) : {};
  } catch {
    error.value = 'Args must be a JSON object.';
    loading.value = false;
    return;
  }
  try {
    const res = await api<{ result: unknown }>('POST', `/v1/tools/${encodeURIComponent(selected.value)}`, args);
    result.value = JSON.stringify(res.result, null, 2);
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <section class="space-y-5">
    <h1 class="text-xl font-semibold">Tool runner</h1>
    <div class="grid gap-4 md:grid-cols-2">
      <div class="card">
        <h2 class="mb-3 font-semibold">Tools</h2>
        <ErrorBox :error="error" />
        <ul class="divide-y divide-slate-100 text-sm">
          <li v-for="t in tools" :key="t.name">
            <button class="flex w-full items-start justify-between gap-2 text-left py-2" @click="pick(t.name)">
              <span>
                <span class="font-mono text-xs">{{ t.name }}</span>
                <span class="block text-xs text-slate-500">{{ t.description }}</span>
              </span>
              <span v-if="t.annotations?.readOnlyHint" class="badge text-xs">read-only</span>
            </button>
          </li>
        </ul>
      </div>
      <div class="card space-y-3">
        <h2 class="font-semibold">{{ current ? `Call ${current.name}` : 'Call a tool' }}</h2>
        <p v-if="current" class="text-xs text-slate-500">{{ current.description }}</p>
        <label class="block">
          <span class="label">Arguments (JSON object)</span>
          <textarea v-model="argsText" rows="5" class="input font-mono text-sm" data-testid="tool-args">{}</textarea>
        </label>
        <button class="btn" :disabled="loading || !selected" @click="call">{{ loading ? 'Calling…' : 'Call tool' }}</button>
        <pre v-if="result" class="overflow-auto rounded-lg bg-slate-50 p-3 font-mono text-xs" data-testid="tool-result">{{ result }}</pre>
      </div>
    </div>
  </section>
</template>
