<script setup lang="ts">
import { ref } from 'vue';
import { api, type Info } from '../api';
import ErrorBox from './ErrorBox.vue';

defineProps<{ info: Info }>();

const url = ref('');
const format = ref<'markdown' | 'text' | 'json'>('markdown');
const render = ref(false);
const loading = ref(false);
const error = ref<string | null>(null);
const output = ref<string | null>(null);
const meta = ref<{ title?: string; canonicalUrl?: string | null; publishedAt?: string | null; author?: string | null } | null>(null);

async function run(): Promise<void> {
  loading.value = true;
  error.value = null;
  output.value = null;
  meta.value = null;
  try {
    const r = await api<Record<string, unknown>>('POST', '/v1/extract', { url: url.value, format: format.value, render: render.value });
    if (format.value === 'json') {
      output.value = JSON.stringify(r, null, 2);
      const d = r as { title?: string; metadata?: { canonicalUrl?: string | null; publishedAt?: string | null; author?: string | null } };
      meta.value = {
        title: d.title,
        canonicalUrl: d.metadata?.canonicalUrl ?? null,
        publishedAt: d.metadata?.publishedAt ?? null,
        author: d.metadata?.author ?? null,
      };
    } else output.value = typeof r['content'] === 'string' ? r['content'] : JSON.stringify(r, null, 2);
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <section class="space-y-5">
    <h1 class="text-xl font-semibold">Extract</h1>
    <form class="card flex flex-col gap-3 md:flex-row md:items-end" @submit.prevent="run">
      <label class="flex-1">
        <span class="label">URL</span>
        <input v-model="url" class="input" type="url" name="url" placeholder="https://example.com/article" required />
      </label>
      <label>
        <span class="label">Format</span>
        <select v-model="format" class="input md:w-36" name="format">
          <option value="markdown">Markdown</option>
          <option value="text">Text</option>
          <option value="json">JSON</option>
        </select>
      </label>
      <label class="flex items-center gap-2 pb-2 text-sm" title="Render with a browser (JavaScript pages)"
        ><input v-model="render" type="checkbox" /> render</label
      >
      <button class="btn" type="submit" :disabled="loading">{{ loading ? 'Extracting…' : 'Extract' }}</button>
    </form>
    <p class="text-xs text-slate-500">
      Fetched by the server under its network policy and robots.txt. Page content is untrusted text and is shown as plain text.
    </p>
    <ErrorBox :error="error" />
    <dl v-if="meta" class="card grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
      <dt class="text-slate-500">Title</dt>
      <dd>{{ meta.title || '—' }}</dd>
      <dt class="text-slate-500">Canonical</dt>
      <dd class="truncate">{{ meta.canonicalUrl || '—' }}</dd>
      <dt class="text-slate-500">Published</dt>
      <dd>{{ meta.publishedAt || 'not stated on the page' }}</dd>
      <dt class="text-slate-500">Author</dt>
      <dd>{{ meta.author || '—' }}</dd>
    </dl>
    <pre
      v-if="output !== null"
      class="max-h-[32rem] overflow-auto rounded-xl bg-slate-900 p-4 text-xs leading-relaxed whitespace-pre-wrap text-slate-100"
      data-testid="extract-output"
      >{{ output }}</pre>
  </section>
</template>
