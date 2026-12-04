<script setup lang="ts">
import { computed } from 'vue';
import type { Info } from '../api';
import { statusClass } from '../status';

const props = defineProps<{ info: Info }>();

const approvalMode = computed(() => props.info.security?.approval.mode ?? 'unknown');
const guardSelectors = computed(() => props.info.security?.approval.guardSelectors ?? false);
const network = computed(() => props.info.network);
</script>

<template>
  <section class="space-y-5">
    <h1 class="text-xl font-semibold">Security</h1>
    <div class="grid gap-4 md:grid-cols-2">
      <div class="card">
        <h2 class="mb-3 font-semibold">Approval policy</h2>
        <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
          <dt class="text-slate-500">Mode</dt>
          <dd>
            <span class="badge text-xs" :class="statusClass(approvalMode)" data-testid="approval-mode">{{ approvalMode }}</span>
          </dd>
          <dt class="text-slate-500">Guard selectors</dt>
          <dd>{{ guardSelectors ? 'enabled' : 'disabled' }}</dd>
        </dl>
        <p class="mt-3 text-xs text-slate-500">
          <code>deny</code> blocks consequential steps, <code>prompt</code> asks for confirmation, <code>allow</code> permits them.
        </p>
      </div>
      <div class="card">
        <h2 class="mb-3 font-semibold">Network policy</h2>
        <dl v-if="network" class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
          <dt class="text-slate-500">Private network</dt>
          <dd>
            <span class="badge text-xs" :class="network.allowPrivateNetwork ? statusClass('failed') : statusClass('ok')">
              {{ network.allowPrivateNetwork ? 'allowed' : 'blocked' }}
            </span>
          </dd>
          <dt class="text-slate-500">Allowed hosts</dt>
          <dd>{{ network.allowedHosts.length ? network.allowedHosts.join(', ') : 'none' }}</dd>
          <dt class="text-slate-500">Blocked hosts</dt>
          <dd>{{ network.blockedHosts.length ? network.blockedHosts.join(', ') : 'none' }}</dd>
        </dl>
        <p v-else class="text-sm text-slate-500">Network policy is not exposed by this server.</p>
        <p class="mt-3 text-xs text-slate-500">Metadata endpoints (e.g. <code>169.254.169.254</code>) stay blocked regardless of settings.</p>
      </div>
    </div>
    <div class="card">
      <h2 class="mb-3 font-semibold">Server tokens</h2>
      <p class="text-sm text-slate-600">
        Requests authenticate with <code>Authorization: Bearer &lt;token&gt;</code>. Each token is an isolated owner for sessions, jobs and browser state.
        Tokens are compared in constant time.
      </p>
    </div>
  </section>
</template>
