<script setup lang="ts">
import { computed, nextTick, ref } from "vue";
import type { UpdateState } from "~shared/store/schema";
import type { DownloadCheck } from "~shared/types";
import logo from "~assets/icons/ytmd.png";

declare const YTMD_GIT_COMMIT_HASH: string;
declare const YTMD_GIT_BRANCH: string;

const props = defineProps<{ version: string; updateState?: UpdateState }>();
const { runtime, openRepository, openReleases, checkForUpdates, restartApplicationForUpdate } = window.ytmd;
const platform = ({ win32: "Windows", darwin: "macOS", linux: "Linux" } as Record<string, string>)[runtime.platform] ?? runtime.platform;
const branch = YTMD_GIT_BRANCH;
const commit = YTMD_GIT_COMMIT_HASH;
const updates: Record<UpdateState, string> = {
  idle: "Check for a newer version.",
  checking: "Checking for updates…",
  downloading: "Downloading update…",
  current: "You're up to date.",
  ready: "Update ready to install.",
  restarting: "Restarting to install…",
  error: "Update failed. Try again or download the latest release.",
  disabled: "This copy uses manual updates."
};
const updating = computed(() => ["checking", "downloading", "restarting"].includes(props.updateState ?? ""));

const checking = ref(false);
const result = ref<DownloadCheck>();
const receipt = ref<HTMLElement>();
const messages: Record<DownloadCheck["status"], string> = {
  match: "Matches the GitHub release. A matching SHA-256 confirms the file is identical, not that it is safe. Don't run a flagged file.",
  mismatch: "Does not match the GitHub release. Do not run this file.",
  unavailable: "Could not verify this download. Check your connection and try again.",
  unsupported: "Unrecognised download. Choose a YTM Desktop release file with its original name.",
  cancelled: "Verification cancelled."
};

async function verify() {
  if (checking.value) return;
  checking.value = true;
  result.value = undefined;
  try {
    result.value = await window.ytmd.verifyDownload();
  } catch {
    result.value = { status: "unavailable" };
  } finally {
    checking.value = false;
  }
  await nextTick();
  receipt.value?.scrollIntoView({ block: "nearest" });
}
</script>

<template>
  <section class="about-tab" aria-label="About">
    <header>
      <img :src="logo" alt="" width="46" height="46" />
      <div>
        <h1>YTM Desktop</h1>
        <p>Version {{ version }} · AaranCloud</p>
      </div>
      <button class="repository-button" @click="openRepository">
        <span class="material-symbols-outlined" aria-hidden="true">code</span>View source on GitHub
      </button>
    </header>

    <dl class="version-info">
      <div>
        <dt>System</dt>
        <dd>{{ platform }} · {{ runtime.arch }}</dd>
      </div>
      <div>
        <dt>Electron</dt>
        <dd>{{ runtime.electron }}</dd>
      </div>
      <div v-if="branch">
        <dt>Branch</dt>
        <dd>{{ branch }}</dd>
      </div>
      <div v-if="commit">
        <dt>Commit</dt>
        <dd :title="commit">{{ commit.slice(0, 7) }}</dd>
      </div>
    </dl>

    <section class="panel" aria-label="Updates">
      <div class="row">
        <div>
          <h2>Updates</h2>
          <p role="status" :class="{ warning: updateState === 'error' }">{{ updateState ? updates[updateState] : "Loading update status…" }}</p>
        </div>
        <button v-if="updateState === 'ready'" class="update-button primary" @click="restartApplicationForUpdate">
          <span class="material-symbols-outlined" aria-hidden="true">upgrade</span>Restart to update
        </button>
        <button v-else-if="updateState && updateState !== 'disabled'" class="update-check-button" :disabled="updating" @click="checkForUpdates">
          <span class="material-symbols-outlined" aria-hidden="true">{{ updating ? "progress_activity" : "update" }}</span>
          {{ updateState === "error" ? "Try again" : "Check for updates" }}
        </button>
        <button v-if="updateState === 'disabled' || updateState === 'error'" class="repository-button" @click="openReleases">
          <span class="material-symbols-outlined" aria-hidden="true">download</span>View latest release
        </button>
      </div>
    </section>

    <section class="panel" aria-label="Download verification">
      <div class="row">
        <div>
          <h2>Download verification</h2>
          <p>Compare a downloaded file with its published SHA-256.</p>
        </div>
        <button class="verify-button" :disabled="checking" @click="verify">
          <span class="material-symbols-outlined" aria-hidden="true">{{ checking ? "progress_activity" : "file_open" }}</span>
          {{ checking ? "Verifying…" : "Verify download" }}
        </button>
      </div>
      <p class="privacy">Only the version is looked up on GitHub. The file stays on this device.</p>
      <div ref="receipt" class="receipt" role="status" aria-atomic="true" :data-status="result?.status">
        <template v-if="result">
          <strong v-if="result.name">{{ result.name }}</strong>
          <p>{{ messages[result.status] }}</p>
          <code v-if="result.sha256">SHA-256: {{ result.sha256 }}</code>
        </template>
      </div>
    </section>
  </section>
</template>

<style scoped>
.about-tab {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  max-width: 760px;
  overflow-wrap: anywhere;
}
header,
.row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
}
header div,
.row div {
  flex: 1 1 180px;
  min-width: 0;
}
h1,
h2,
dl,
dd {
  margin: 0;
}
h1 {
  font-size: 23px;
  letter-spacing: -0.035em;
}
h2 {
  font-size: 15px;
}
p,
dt {
  margin: 4px 0 0;
  color: #bcb9c5;
  font-size: 13px;
  line-height: 1.45;
}
.version-info {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 104px), 1fr));
  gap: 10px;
}
dt {
  font-size: 12px;
}
dd {
  margin-top: 3px;
  font-size: 14px;
  font-weight: 550;
}
header p,
dd,
.receipt {
  user-select: text;
}
.panel {
  padding: clamp(12px, 2vw, 18px);
  background: #ffffff07;
  border-radius: 14px;
  border: 1px solid #ffffff14;
}
button {
  display: inline-flex;
  justify-content: center;
  align-items: center;
  gap: 7px;
  min-height: 44px;
  max-width: 100%;
  padding: 8px 12px;
  font-size: 13px;
  font-weight: 550;
  background: #ffffff08;
  color: #f6f7fb;
  border: 1px solid #ffffff24;
  border-radius: 10px;
  cursor: pointer;
}
button.primary {
  color: #27050b;
  background: #ff7884;
}
button:hover:enabled {
  border-color: #ff7884;
}
button:disabled {
  cursor: progress;
  opacity: 0.75;
}
button span {
  font-size: 19px;
}
@media (prefers-reduced-motion: no-preference) {
  button:disabled span {
    animation: spin 1s linear infinite;
  }
}
@keyframes spin {
  to {
    transform: rotate(1turn);
  }
}
.privacy {
  font-size: 12px;
  margin-top: 12px;
}
.receipt[data-status] {
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid #ffffff15;
  font-size: 13px;
}
.receipt[data-status="match"] p {
  color: #91dec2;
}
.warning,
.receipt[data-status="mismatch"] p {
  color: #ff97a0;
}
code {
  display: block;
  margin-top: 8px;
  line-height: 1.5;
  color: #cbc8d4;
}
</style>
