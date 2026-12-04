<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { api, type Info, type Tool } from '../api';
import ErrorBox from './ErrorBox.vue';

defineProps<{ info: Info }>();

const tools = ref<Tool[]>([]);
const error = ref<string | null>(null);

onMounted(async () => {
  try {
    tools.value = (await api<{ tools: Tool[] }>('GET', '/v1/tools')).tools;
  } catch (e) {
    error.value = (e as Error).message;
  }
});
</script>

<template>
  <section class="space-y-5">
    <h1 class="text-xl font-semibold">Agent tools</h1>
    <p class="text-sm text-slate-600">
      Tools exposed at <code>POST /v1/tools/:name</code> and over MCP. Consequential actions still go through the server's approval policy.
    </p>
    <ErrorBox :error="error" />
    <div class="grid gap-4 md:grid-cols-2">
      <article v-for="t in tools" :key="t.name" class="card" data-testid="tool-card">
        <div class="flex flex-wrap items-center gap-2">
          <h2 class="font-mono text-sm font-semibold">{{ t.name }}</h2>
          <span v-if="t.annotations?.readOnlyHint" class="badge bg-emerald-100 text-emerald-800">read-only</span>
          <span v-if="t.annotations?.destructiveHint" class="badge bg-rose-100 text-rose-800">may change state</span>
        </div>
        <p class="mt-1 text-sm text-slate-700">{{ t.description }}</p>
        <ul v-if="t.inputSchema.properties" class="mt-3 space-y-1 text-xs">
          <li v-for="(p, name) in t.inputSchema.properties" :key="name">
            <code class="font-semibold">{{ name }}</code>
            <span class="text-slate-500"> {{ p.type ?? '' }}{{ t.inputSchema.required?.includes(String(name)) ? ' · required' : '' }}</span>
            <span v-if="p.description" class="text-slate-600"> — {{ p.description }}</span>
          </li>
        </ul>
      </article>
    </div>
  </section>
</template>
