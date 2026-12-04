<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { api, type Info, type Health } from '../api';
import { statusClass } from '../status';
import ErrorBox from './ErrorBox.vue';

defineProps<{ info: Info }>();

const health = ref<Health | null>(null);
const error = ref<string | null>(null);

async function load(): Promise<void> {
  try {
    health.value = await api<Health>('GET', '/health');
    error.value = null;
  } catch (e) {
    error.value = (e as Error).message;
  }
}
onMounted(load);
</script>

<template>
  <section class="space-y-5">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h1 class="text-xl font-semibold">Browser engines</h1>
      <button class="btn-secondary" @click="load">Refresh</button>
    </div>
    <ErrorBox :error="error" />
    <div class="grid gap-4 md:grid-cols-2">
      <div class="card">
        <h2 class="mb-3 font-semibold">Installed engines</h2>
        <ul class="divide-y divide-slate-100 text-sm">
          <li v-for="e in info.engines" :key="e.engine" class="flex items-center justify-between gap-2 py-2">
            <span class="font-medium">{{ e.engine }}</span>
            <span class="badge text-xs" :class="e.available ? statusClass('ok') : statusClass('failed')">
              {{ e.available ? 'available' : 'not installed' }}
            </span>
          </li>
        </ul>
        <p class="mt-3 text-xs text-slate-500">Install engines with <code>bashirweb browser install --with-deps &lt;engine&gt;</code>.</p>
      </div>
      <div class="card">
        <h2 class="mb-3 font-semibold">Active executable</h2>
        <ul v-if="health?.checks?.engines" class="divide-y divide-slate-100 text-sm">
          <li v-for="e in health.checks.engines" :key="e.engine" class="py-1.5">
            <div class="flex justify-between gap-2">
              <span class="font-medium">{{ e.engine }}</span>
              <span class="text-xs text-slate-500">{{ e.source }}</span>
            </div>
            <div class="truncate font-mono text-xs text-slate-500" :title="e.executablePath ?? ''">{{ e.executablePath ?? 'default' }}</div>
          </li>
        </ul>
        <p v-else class="text-sm text-slate-500">Install and launch a browser to see the active executable.</p>
      </div>
    </div>
  </section>
</template>
