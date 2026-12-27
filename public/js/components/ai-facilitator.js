// M6: AI Facilitator slide-over drawer (cluster stickies, text-to-diagram, board summary & action items).
// Streams async job progress over WebSocket and supports synced Undo/Redo for everyone.
// Uses safe DOM APIs only (textContent), zero innerHTML injection of user or AI data.

function formatAiRelativeTime(tsMs) {
  const diffSec = Math.max(0, Math.round((Date.now() - Number(tsMs || 0)) / 1000));
  if (diffSec < 10) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return new Date(Number(tsMs)).toLocaleDateString();
}

function truncateAiText(text, maxLen = 44) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1).trim()}…` : clean;
}

function getAiTaskLabel(taskType) {
  if (taskType === 'cluster') return 'Cluster';
  if (taskType === 'diagram') return 'Diagram';
  if (taskType === 'summarize') return 'Summary';
  if (taskType === 'critique') return 'Critique';
  if (taskType === 'voice') return 'Voice';
  return 'AI Task';
}

function getAiJobTitle(job) {
  const base = getAiTaskLabel(job?.taskType);
  const input = job?.input || {};
  const result = job?.result || {};

  if (job?.taskType === 'cluster') {
    const count = Number(result.stickyCount || input.stickyCount || (Array.isArray(input.objectIds) ? input.objectIds.length : 0));
    if (count > 0) return `${base} · ${count} notes`;
    if (input.instructions) return `${base} · ${truncateAiText(input.instructions, 28)}`;
    return base;
  }
  if (job?.taskType === 'diagram') {
    const topic = result.title || input.prompt;
    return topic ? `${base} · ${truncateAiText(topic, 32)}` : base;
  }
  if (job?.taskType === 'summarize') {
    if (input.focus) return `${base} · ${truncateAiText(input.focus, 30)}`;
    if (input.objectCount > 0) return `${base} · ${input.objectCount} items`;
    return base;
  }
  if (job?.taskType === 'critique') {
    if (input.focus) return `${base} · ${truncateAiText(input.focus, 30)}`;
    if (Array.isArray(result.findings)) return `${base} · ${result.findings.length} findings`;
    return base;
  }
  if (job?.taskType === 'voice') {
    const isDiagram = job?.result?.mode === 'diagram' || job?.input?.mode === 'diagram';
    const prefix = isDiagram ? 'Voice Diagram' : base;
    const topic = result.title || input.instructions;
    return topic ? `${prefix} · ${truncateAiText(topic, 30)}` : `${prefix} · Note`;
  }
  return base;
}

function getAiJobContextLine(job) {
  const input = job?.input || {};
  const result = job?.result || {};

  if (job?.taskType === 'cluster') {
    const themeNames = Array.isArray(result.themes)
      ? result.themes.map((t) => String(t?.title || '').trim()).filter(Boolean)
      : [];
    if (themeNames.length > 0) return `Groups: ${themeNames.join(', ')}`;
    if (input.instructions) return `Hint: ${truncateAiText(input.instructions, 72)}`;
  }
  if (job?.taskType === 'diagram' && input.prompt) {
    return `Prompt: ${truncateAiText(input.prompt, 76)}`;
  }
  if (job?.taskType === 'summarize' && input.focus) {
    return `Focus: ${truncateAiText(input.focus, 76)}`;
  }
  if (job?.taskType === 'critique' && input.focus) {
    return `Focus: ${truncateAiText(input.focus, 76)}`;
  }
  if (job?.taskType === 'voice' && input.instructions) {
    return `Hint: ${truncateAiText(input.instructions, 72)}`;
  }
  return '';
}

function createAiFacilitatorController({
  boardId,
  activityDotEl = null,
  getSelectedStickyIds = () => [],
  onApplied = () => {},
  onUndoStateChanged = () => {},
  onToast = () => {},
}) {
  let role = 'viewer';
  let currentUserId = '';
  let canEdit = false;
  let canComment = false;
  let activeTab = 'cluster';
  let jobs = [];
  let backdropEl = null;
  let jobsListEl = null;
  let selectionBoxEl = null;
  let clusterSubmitBtn = null;
  let diagramSubmitBtn = null;
  let summarySubmitBtn = null;
  let summaryCanvasWrapEl = null;
  let summaryCanvasChk = null;
  let critiqueSubmitBtn = null;
  let critiqueNoteEl = null;
  let voiceSubmitBtn = null;
  let voiceRecordBtn = null;
  let voiceStatusEl = null;
  let voiceTranscriptEl = null;
  let errorBoxEl = null;
  let isSubmitting = false;
  let submitStartedAt = 0;
  let activeTimerId = null;
  let pollTimerId = null;

  // Voice recording state (SpeechRecognition + MediaRecorder fallback for Gemini transcription)
  let isRecording = false;
  let mediaRecorder = null;
  let mediaStream = null;
  let recordedChunks = [];
  let recordedAudioBase64 = '';
  let recordedMimeType = 'audio/webm';
  let speechRecognition = null;
  let recordTimerId = null;
  let recordStartedAt = 0;

  // Tracks chronological order of latest un-undone AI job vs local Yjs edits for Ctrl+Z integration
  let lastLocalEditAt = 0;
  let lastAiRedoStack = [];

  function setRole(nextRole, nextUserId) {
    role = String(nextRole || 'viewer');
    if (nextUserId !== undefined) {
      currentUserId = String(nextUserId || '');
    }
    canEdit = role === 'owner' || role === 'editor';
    canComment = canEdit || role === 'commenter';
    if (!canEdit && activeTab !== 'summarize' && !(canComment && activeTab === 'critique')) {
      activeTab = canComment ? 'critique' : 'summarize';
    }
    syncRoleUI();
    renderJobs();
  }

  function noteLocalEdit() {
    lastLocalEditAt = Date.now();
  }

  function getLatestUndoableAiJob(hasLocalUndo = false) {
    if (hasLocalUndo) {
      return jobs.find((j) => j.canUndo && j.completedAt && j.completedAt >= lastLocalEditAt) || null;
    }
    return jobs.find((j) => j.canUndo) || null;
  }

  function getLatestRedoableAiJob() {
    for (let i = lastAiRedoStack.length - 1; i >= 0; i -= 1) {
      const id = lastAiRedoStack[i];
      const job = jobs.find((j) => j.id === id && j.canRedo);
      if (job) return job;
    }
    return null;
  }

  function hasAnyUndoableAiJob() {
    return Boolean(canEdit && jobs.some((j) => j.canUndo));
  }

  function hasAnyRedoableAiJob() {
    return Boolean(canEdit && getLatestRedoableAiJob());
  }

  function isAiBusy() {
    return jobs.some((j) => j.status === 'queued' || j.status === 'running');
  }

  function getMyActiveJob() {
    if (!currentUserId) return null;
    return jobs.find((j) => (
      (j.status === 'queued' || j.status === 'running')
      && String(j.userId || '') === currentUserId
    )) || null;
  }

  function isMyAiBusy() {
    return isSubmitting || Boolean(getMyActiveJob());
  }

  function getMyBusyLabel() {
    const mine = getMyActiveJob();
    const startMs = Number(mine?.createdAt || submitStartedAt || 0);
    const elapsed = startMs > 0 ? formatElapsedLabel(Date.now() - startMs, { decimals: false }) : '0s';
    return `AI in progress... (${elapsed})`;
  }

  function formatElapsedLabel(ms, { decimals = true } = {}) {
    const safeMs = Math.max(0, Number(ms || 0));
    const totalSec = safeMs / 1000;
    if (totalSec >= 60) {
      const mins = Math.floor(totalSec / 60);
      const secs = Math.floor(totalSec % 60);
      return `${mins}m ${String(secs).padStart(2, '0')}s`;
    }
    return decimals ? `${totalSec.toFixed(1)}s` : `${Math.floor(totalSec)}s`;
  }

  function getJobUserLabel(job) {
    if (currentUserId && String(job?.userId || '') === currentUserId) {
      return 'You';
    }
    return String(job?.userName || 'System').trim() || 'System';
  }

  function updateElapsedLabels() {
    if (!backdropEl) return;
    if (isMyAiBusy()) {
      const label = getMyBusyLabel();
      if (clusterSubmitBtn) clusterSubmitBtn.textContent = label;
      if (diagramSubmitBtn) diagramSubmitBtn.textContent = label;
      if (summarySubmitBtn) summarySubmitBtn.textContent = label;
      if (critiqueSubmitBtn) critiqueSubmitBtn.textContent = label;
      if (voiceSubmitBtn) voiceSubmitBtn.textContent = label;
    }
    if (jobsListEl) {
      const nodes = jobsListEl.querySelectorAll('[data-ai-elapsed-start]');
      for (const el of nodes) {
        const start = Number(el.getAttribute('data-ai-elapsed-start') || 0);
        if (start > 0) {
          el.textContent = formatElapsedLabel(Date.now() - start, { decimals: true });
        }
      }
    }
  }

  function stopElapsedTimer() {
    if (activeTimerId) {
      clearInterval(activeTimerId);
      activeTimerId = null;
    }
    if (pollTimerId) {
      clearInterval(pollTimerId);
      pollTimerId = null;
    }
  }

  function syncElapsedTimer() {
    if (backdropEl && isAiBusy()) {
      if (!activeTimerId) {
        activeTimerId = setInterval(updateElapsedLabels, 200);
      }
      if (!pollTimerId) {
        pollTimerId = setInterval(() => {
          if (backdropEl && isAiBusy()) {
            loadJobs();
          } else {
            stopElapsedTimer();
          }
        }, 3000);
      }
    } else {
      stopElapsedTimer();
    }
  }

  function updateActivityDot() {
    if (!activityDotEl) return;
    activityDotEl.hidden = !isAiBusy();
  }

  function showError(msg) {
    if (!errorBoxEl) return;
    if (!msg) {
      errorBoxEl.hidden = true;
      errorBoxEl.textContent = '';
      return;
    }
    errorBoxEl.textContent = msg;
    errorBoxEl.hidden = false;
  }

  function upsertJob(job) {
    if (!job || !job.id) return;
    const idx = jobs.findIndex((j) => j.id === job.id);
    if (idx >= 0) {
      jobs[idx] = job;
    } else {
      jobs.unshift(job);
    }
    jobs.sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
    if (jobs.length > 20) jobs.length = 20;
    updateActivityDot();
    syncRoleUI();
    renderJobs();
    onUndoStateChanged();
  }

  async function loadJobs() {
    try {
      const data = await api(`/api/boards/${encodeURIComponent(boardId)}/ai/jobs`);
      jobs = Array.isArray(data.jobs) ? data.jobs : [];
      updateActivityDot();
      syncRoleUI();
      renderJobs();
      onUndoStateChanged();
    } catch (err) {
      if (backdropEl) showError(err.message || 'Could not load AI jobs.');
    }
  }

  function canUndoJob(job) {
    return job?.taskType === 'critique' ? canComment : canEdit;
  }

  async function runUndoJob(jobId) {
    const target = jobs.find((j) => j.id === jobId);
    if (!jobId || (target && !canUndoJob(target))) return false;
    try {
      const res = await api(
        `/api/boards/${encodeURIComponent(boardId)}/ai/jobs/${encodeURIComponent(jobId)}/undo`,
        { method: 'POST' },
      );
      if (res?.job) {
        lastAiRedoStack = lastAiRedoStack.filter((id) => id !== jobId);
        lastAiRedoStack.push(jobId);
        upsertJob(res.job);
      }
      onToast(target?.taskType === 'critique' ? 'Removed AI critique comments.' : 'Undid AI edit for everyone.');
      return true;
    } catch (err) {
      onToast(err.message || 'Could not undo AI edit.');
      return false;
    }
  }

  async function runRedoJob(jobId) {
    const target = jobs.find((j) => j.id === jobId);
    if (!jobId || (target && !canUndoJob(target))) return false;
    try {
      const res = await api(
        `/api/boards/${encodeURIComponent(boardId)}/ai/jobs/${encodeURIComponent(jobId)}/redo`,
        { method: 'POST' },
      );
      if (res?.job) {
        lastAiRedoStack = lastAiRedoStack.filter((id) => id !== jobId);
        upsertJob(res.job);
      }
      onToast(target?.taskType === 'critique' ? 'Restored AI critique comments.' : 'Redid AI edit for everyone.');
      return true;
    } catch (err) {
      onToast(err.message || 'Could not redo AI edit.');
      return false;
    }
  }

  function canCancelJob(job) {
    return Boolean(
      job
      && (job.status === 'queued' || job.status === 'running')
      && currentUserId
      && String(job.userId || '') === currentUserId,
    );
  }

  async function runCancelJob(jobId) {
    if (!jobId) return false;
    try {
      const res = await api(
        `/api/boards/${encodeURIComponent(boardId)}/ai/jobs/${encodeURIComponent(jobId)}/cancel`,
        { method: 'POST' },
      );
      if (res?.job) upsertJob(res.job);
      onToast('AI task cancelled.');
      return true;
    } catch (err) {
      onToast(err.message || 'Could not cancel AI task.');
      await loadJobs();
      return false;
    }
  }

  async function tryUndoLatestAi(hasLocalUndo = false) {
    const job = getLatestUndoableAiJob(hasLocalUndo);
    if (!job) return false;
    return runUndoJob(job.id);
  }

  async function tryRedoLatestAi() {
    const job = getLatestRedoableAiJob();
    if (!job) return false;
    return runRedoJob(job.id);
  }

  function handleWsEvent(msg) {
    if (!msg || !msg.job) return;
    upsertJob(msg.job);
    if (msg.type === 'ai:completed') {
      lastAiRedoStack = [];
      onToast(`AI ready: ${msg.job.stage || getAiTaskLabel(msg.job.taskType)}`);
      if (msg.job.applyMeta?.applied) {
        onApplied(msg.job);
      }
    } else if (msg.type === 'ai:failed') {
      const errText = msg.job.errorMessage || 'AI task failed.';
      if (backdropEl) showError(errText);
      onToast(errText);
    }
  }

  function updateSelectionSummary() {
    if (!selectionBoxEl || !clusterSubmitBtn) return;
    const ids = getSelectedStickyIds();
    const myBusy = isMyAiBusy();
    clusterSubmitBtn.textContent = myBusy ? getMyBusyLabel() : 'Cluster Selected Stickies';
    if (!canEdit) {
      selectionBoxEl.className = 'ai-selection-box';
      selectionBoxEl.textContent = 'Editor role is required to cluster sticky notes.';
      clusterSubmitBtn.disabled = true;
      return;
    }
    if (ids.length < 2) {
      selectionBoxEl.className = 'ai-selection-box';
      selectionBoxEl.textContent = ids.length === 1
        ? '1 sticky note selected. Select at least 2 sticky notes on the canvas.'
        : 'Select 2 or more sticky notes on the canvas (Shift+Click or drag a box).';
      clusterSubmitBtn.disabled = true;
    } else {
      selectionBoxEl.className = 'ai-selection-box ready';
      selectionBoxEl.textContent = `${ids.length} sticky notes selected and ready to cluster.`;
      clusterSubmitBtn.disabled = myBusy;
    }
  }

  function syncRoleUI() {
    if (!backdropEl) return;
    const myBusy = isMyAiBusy();
    const myBusyLabel = myBusy ? getMyBusyLabel() : '';
    if (clusterSubmitBtn) {
      updateSelectionSummary();
    }
    if (diagramSubmitBtn) {
      diagramSubmitBtn.disabled = !canEdit || myBusy;
      diagramSubmitBtn.textContent = myBusy ? myBusyLabel : 'Generate Diagram';
    }
    if (summarySubmitBtn) {
      summarySubmitBtn.disabled = myBusy;
      summarySubmitBtn.textContent = myBusy ? myBusyLabel : 'Summarize Board';
    }
    if (summaryCanvasWrapEl) {
      summaryCanvasWrapEl.hidden = !canEdit;
    }
    if (summaryCanvasChk && !canEdit) {
      summaryCanvasChk.checked = false;
    }
    if (critiqueSubmitBtn) {
      critiqueSubmitBtn.disabled = !canComment || myBusy;
      critiqueSubmitBtn.textContent = myBusy ? myBusyLabel : 'Critique System Design';
    }
    if (critiqueNoteEl) {
      critiqueNoteEl.textContent = canComment
        ? 'Reviews your board architecture for bottlenecks, single points of failure, security gaps, and leaves pinned comments.'
        : 'Commenter role or higher is required to post AI critique comments.';
    }
    if (voiceSubmitBtn) {
      voiceSubmitBtn.disabled = !canEdit || myBusy;
      voiceSubmitBtn.textContent = myBusy ? myBusyLabel : 'Create from Voice';
    }
    if (voiceRecordBtn) {
      voiceRecordBtn.disabled = !canEdit || (myBusy && !isRecording);
    }
    syncElapsedTimer();
  }

  function stopVoiceRecording({ clearStatus = false } = {}) {
    if (recordTimerId) {
      clearInterval(recordTimerId);
      recordTimerId = null;
    }
    if (speechRecognition) {
      try { speechRecognition.stop(); } catch {}
      speechRecognition = null;
    }
    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
      try { mediaRecorder.stop(); } catch {}
    }
    if (mediaStream) {
      for (const track of mediaStream.getTracks()) {
        try { track.stop(); } catch {}
      }
      mediaStream = null;
    }
    isRecording = false;
    if (voiceRecordBtn) {
      voiceRecordBtn.classList.remove('recording');
      voiceRecordBtn.textContent = 'Record Voice';
    }
    if (clearStatus && voiceStatusEl) {
      voiceStatusEl.textContent = '';
    }
  }

  async function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const result = String(reader.result || '');
        const comma = result.indexOf(',');
        resolve(comma >= 0 ? result.slice(comma + 1) : result);
      };
      reader.onerror = () => reject(new Error('Could not read recorded audio.'));
      reader.readAsDataURL(blob);
    });
  }

  async function toggleVoiceRecording() {
    if (!canEdit) return;
    if (isRecording) {
      stopVoiceRecording();
      if (voiceStatusEl) {
        voiceStatusEl.textContent = recordedAudioBase64 || (voiceTranscriptEl?.value || '').trim()
          ? 'Recording saved. Review or click Create from Voice.'
          : 'Processing audio clip...';
      }
      return;
    }

    showError('');
    recordedAudioBase64 = '';
    recordedChunks = [];
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showError('Microphone access is not available in this browser. You can still type or paste a transcript below.');
      return;
    }

    try {
      mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      showError('Microphone permission denied. Allow microphone access or paste a transcript below.');
      return;
    }

    isRecording = true;
    recordStartedAt = Date.now();
    if (voiceRecordBtn) {
      voiceRecordBtn.classList.add('recording');
      voiceRecordBtn.textContent = 'Stop Recording';
    }
    if (voiceStatusEl) {
      voiceStatusEl.textContent = 'Listening... 0s';
    }
    recordTimerId = setInterval(() => {
      const elapsed = Math.floor((Date.now() - recordStartedAt) / 1000);
      if (voiceStatusEl && isRecording) {
        voiceStatusEl.textContent = `Listening... ${elapsed}s`;
      }
      if (elapsed >= 90 && isRecording) {
        stopVoiceRecording();
      }
    }, 500);

    // Real-time browser SpeechRecognition when supported
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (SpeechRec) {
      try {
        speechRecognition = new SpeechRec();
        speechRecognition.continuous = true;
        speechRecognition.interimResults = false;
        speechRecognition.lang = navigator.language || 'en-US';
        const baseText = (voiceTranscriptEl?.value || '').trim();
        let captured = '';
        speechRecognition.onresult = (event) => {
          for (let i = event.resultIndex; i < event.results.length; i += 1) {
            if (event.results[i].isFinal && event.results[i][0]?.transcript) {
              captured += `${event.results[i][0].transcript.trim()} `;
            }
          }
          if (voiceTranscriptEl) {
            voiceTranscriptEl.value = [baseText, captured.trim()].filter(Boolean).join(' ');
          }
        };
        speechRecognition.onerror = () => {};
        speechRecognition.start();
      } catch {
        speechRecognition = null;
      }
    }

    // Parallel MediaRecorder capture so server can transcribe via Gemini even without SpeechRecognition
    if (typeof MediaRecorder !== 'undefined') {
      try {
        const preferredTypes = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'];
        const supportedType = preferredTypes.find((t) => MediaRecorder.isTypeSupported?.(t)) || '';
        mediaRecorder = supportedType ? new MediaRecorder(mediaStream, { mimeType: supportedType }) : new MediaRecorder(mediaStream);
        recordedMimeType = (mediaRecorder.mimeType || supportedType || 'audio/webm').split(';')[0];
        mediaRecorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) recordedChunks.push(ev.data);
        };
        mediaRecorder.onstop = async () => {
          if (recordedChunks.length === 0) return;
          const blob = new Blob(recordedChunks, { type: recordedMimeType });
          try {
            recordedAudioBase64 = await blobToBase64(blob);
            if (voiceStatusEl && !isRecording) {
              const kb = Math.max(1, Math.round(blob.size / 1024));
              voiceStatusEl.textContent = (voiceTranscriptEl?.value || '').trim()
                ? `Transcript ready (+${kb} KB audio clip).`
                : `Audio clip ready (${kb} KB). Click Create Sticky Notes to transcribe with Gemini.`;
            }
          } catch {
            // Keep transcript if any
          }
        };
        mediaRecorder.start(250);
      } catch {
        mediaRecorder = null;
      }
    }
  }

  function buildCritiqueView(result) {
    const box = document.createElement('div');
    box.className = 'ai-summary-box';

    if (result.summary) {
      const sum = document.createElement('div');
      sum.textContent = result.summary;
      box.appendChild(sum);
    }

    const findings = Array.isArray(result.findings) ? result.findings : [];
    for (const f of findings) {
      const row = document.createElement('div');
      row.className = 'ai-critique-item';
      const top = document.createElement('div');
      top.className = 'ai-critique-head';
      const sev = document.createElement('span');
      const sevKey = String(f.severity || 'medium').toLowerCase();
      sev.className = `ai-critique-sev ${sevKey}`;
      sev.textContent = sevKey.toUpperCase();
      const title = document.createElement('span');
      title.className = 'ai-critique-title';
      title.textContent = `${f.category ? `${f.category}: ` : ''}${f.title || ''}`;
      top.append(sev, title);
      const body = document.createElement('div');
      body.className = 'ai-critique-rec';
      body.textContent = f.recommendation || '';
      row.append(top, body);
      box.appendChild(row);
    }

    return box;
  }

  function buildSummaryView(summary) {
    const box = document.createElement('div');
    box.className = 'ai-summary-box';

    const overviewWrap = document.createElement('div');
    const overviewHead = document.createElement('div');
    overviewHead.className = 'ai-summary-heading';
    overviewHead.textContent = 'Overview';
    const overviewText = document.createElement('div');
    overviewText.textContent = summary.overview || '';
    overviewWrap.append(overviewHead, overviewText);
    box.appendChild(overviewWrap);

    if (Array.isArray(summary.keyThemes) && summary.keyThemes.length > 0) {
      const wrap = document.createElement('div');
      const head = document.createElement('div');
      head.className = 'ai-summary-heading';
      head.textContent = 'Key Themes';
      const ul = document.createElement('ul');
      ul.className = 'ai-summary-list';
      for (const theme of summary.keyThemes) {
        const li = document.createElement('li');
        li.textContent = theme;
        ul.appendChild(li);
      }
      wrap.append(head, ul);
      box.appendChild(wrap);
    }

    if (Array.isArray(summary.actionItems) && summary.actionItems.length > 0) {
      const wrap = document.createElement('div');
      const head = document.createElement('div');
      head.className = 'ai-summary-heading';
      head.textContent = 'Action Items';
      const ul = document.createElement('ul');
      ul.className = 'ai-summary-list';
      for (const item of summary.actionItems) {
        const li = document.createElement('li');
        const prio = String(item.priority || 'medium').toUpperCase();
        li.textContent = `[${prio}] ${item.task} — ${item.owner || 'Unassigned'}`;
        ul.appendChild(li);
      }
      wrap.append(head, ul);
      box.appendChild(wrap);
    }

    if (Array.isArray(summary.decisions) && summary.decisions.length > 0) {
      const wrap = document.createElement('div');
      const head = document.createElement('div');
      head.className = 'ai-summary-heading';
      head.textContent = 'Decisions';
      const ul = document.createElement('ul');
      ul.className = 'ai-summary-list';
      for (const d of summary.decisions) {
        const li = document.createElement('li');
        li.textContent = d;
        ul.appendChild(li);
      }
      wrap.append(head, ul);
      box.appendChild(wrap);
    }

    if (Array.isArray(summary.openQuestions) && summary.openQuestions.length > 0) {
      const wrap = document.createElement('div');
      const head = document.createElement('div');
      head.className = 'ai-summary-heading';
      head.textContent = 'Open Questions';
      const ul = document.createElement('ul');
      ul.className = 'ai-summary-list';
      for (const q of summary.openQuestions) {
        const li = document.createElement('li');
        li.textContent = q;
        ul.appendChild(li);
      }
      wrap.append(head, ul);
      box.appendChild(wrap);
    }

    return box;
  }

  function renderJobs() {
    if (!jobsListEl) return;
    jobsListEl.textContent = '';

    if (jobs.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'ai-empty';
      empty.textContent = 'No AI runs yet. Try clustering stickies, drawing a diagram, or summarizing this board.';
      jobsListEl.appendChild(empty);
      return;
    }

    for (const job of jobs) {
      const isJobActive = job.status === 'queued' || job.status === 'running';
      const card = document.createElement('div');
      card.className = `ai-job-card ${job.status === 'failed' ? 'failed' : ''} ${job.status === 'cancelled' ? 'cancelled' : ''}`.trim();

      const head = document.createElement('div');
      head.className = 'ai-job-head';
      const title = document.createElement('span');
      title.className = 'ai-job-title';
      title.textContent = getAiJobTitle(job);
      title.title = title.textContent;

      const status = document.createElement('span');
      status.className = `ai-job-status ${job.status}`;
      if (isJobActive) {
        const dot = document.createElement('span');
        dot.className = 'ai-status-dot';
        const pct = Math.max(0, Math.min(100, Number(job.progress || 0)));
        status.append(dot, document.createTextNode(job.status === 'queued' ? 'queued' : `${pct}%`));
      } else {
        status.textContent = job.status === 'completed' && job.applyMeta?.undone ? 'undone' : job.status;
      }
      head.append(title, status);
      card.appendChild(head);

      const contextLine = getAiJobContextLine(job);
      if (contextLine) {
        const ctxEl = document.createElement('div');
        ctxEl.className = 'ai-job-context';
        ctxEl.textContent = contextLine;
        card.appendChild(ctxEl);
      }

      const stage = document.createElement('div');
      stage.className = 'ai-job-stage';
      stage.textContent = job.status === 'failed'
        ? (job.errorMessage || 'AI task failed.')
        : job.status === 'cancelled'
          ? 'Cancelled by user'
          : (job.stage || `${job.progress || 0}%`);
      card.appendChild(stage);

      if (isJobActive) {
        const track = document.createElement('div');
        track.className = 'ai-progress-track';
        const fill = document.createElement('div');
        fill.className = 'ai-progress-fill active';
        fill.style.width = `${Math.max(12, Math.min(100, Number(job.progress || 0)))}%`;
        track.appendChild(fill);
        card.appendChild(track);
      }

      if (job.status === 'completed' && job.taskType === 'summarize' && job.result) {
        card.appendChild(buildSummaryView(job.result));
      } else if (job.status === 'completed' && job.taskType === 'critique' && job.result) {
        card.appendChild(buildCritiqueView(job.result));
      } else if (job.status === 'completed' && job.taskType === 'voice' && job.result?.transcript) {
        const box = document.createElement('div');
        box.className = 'ai-summary-box';
        const head = document.createElement('div');
        head.className = 'ai-summary-heading';
        head.textContent = 'Transcript';
        const text = document.createElement('div');
        text.textContent = job.result.transcript;
        box.append(head, text);
        card.appendChild(box);
      }

      const footer = document.createElement('div');
      footer.className = 'ai-job-footer';

      const meta = document.createElement('span');
      meta.className = 'ai-job-meta';
      const metaParts = [`By ${getJobUserLabel(job)}`, formatAiRelativeTime(job.createdAt)];
      if (!isJobActive && job.usage?.latencyMs > 0) {
        metaParts.push(`${(job.usage.latencyMs / 1000).toFixed(1)}s`);
      }
      if (!isJobActive && job.usage?.totalTokens > 0) {
        metaParts.push(`${job.usage.totalTokens} tok`);
      }
      meta.textContent = metaParts.join(' · ');
      if (isJobActive) {
        const startMs = Number(job.createdAt || Date.now());
        const sep = document.createTextNode(' · ');
        const timerSpan = document.createElement('span');
        timerSpan.className = 'ai-job-timer';
        timerSpan.setAttribute('data-ai-elapsed-start', String(startMs));
        timerSpan.textContent = formatElapsedLabel(Date.now() - startMs, { decimals: true });
        meta.append(sep, timerSpan);
      }
      if (job.usage?.model) {
        meta.title = `Model: ${job.usage.model}`;
      }
      footer.appendChild(meta);

      const actions = document.createElement('div');
      actions.className = 'ai-job-actions';
      const allowUndo = canUndoJob(job);
      if (canCancelJob(job)) {
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'ai-job-btn cancel';
        cancelBtn.textContent = 'Cancel';
        cancelBtn.addEventListener('click', () => {
          cancelBtn.disabled = true;
          cancelBtn.textContent = 'Cancelling...';
          runCancelJob(job.id);
        });
        actions.appendChild(cancelBtn);
      } else if (allowUndo && job.canUndo) {
        const undoBtn = document.createElement('button');
        undoBtn.type = 'button';
        undoBtn.className = 'ai-job-btn';
        undoBtn.textContent = 'Undo';
        undoBtn.addEventListener('click', () => {
          undoBtn.disabled = true;
          runUndoJob(job.id).finally(() => {
            undoBtn.disabled = false;
          });
        });
        actions.appendChild(undoBtn);
      } else if (allowUndo && job.canRedo) {
        const redoBtn = document.createElement('button');
        redoBtn.type = 'button';
        redoBtn.className = 'ai-job-btn';
        redoBtn.textContent = 'Redo';
        redoBtn.addEventListener('click', () => {
          redoBtn.disabled = true;
          runRedoJob(job.id).finally(() => {
            redoBtn.disabled = false;
          });
        });
        actions.appendChild(redoBtn);
      }
      footer.appendChild(actions);
      card.appendChild(footer);

      jobsListEl.appendChild(card);
    }
  }

  function close() {
    stopVoiceRecording({ clearStatus: true });
    stopElapsedTimer();
    if (!backdropEl) return;
    document.removeEventListener('keydown', onKeyDown);
    backdropEl.remove();
    backdropEl = null;
    jobsListEl = null;
    selectionBoxEl = null;
    clusterSubmitBtn = null;
    diagramSubmitBtn = null;
    summarySubmitBtn = null;
    summaryCanvasWrapEl = null;
    summaryCanvasChk = null;
    critiqueSubmitBtn = null;
    critiqueNoteEl = null;
    voiceSubmitBtn = null;
    voiceRecordBtn = null;
    voiceStatusEl = null;
    voiceTranscriptEl = null;
    errorBoxEl = null;
  }

  function onKeyDown(e) {
    if (e.key === 'Escape') close();
  }

  function open(preferredTab = null) {
    if (preferredTab) activeTab = preferredTab;
    if (!canEdit && activeTab !== 'summarize' && !(canComment && activeTab === 'critique')) {
      activeTab = canComment ? 'critique' : 'summarize';
    }
    if (backdropEl) {
      updateSelectionSummary();
      loadJobs();
      return;
    }

    const backdrop = document.createElement('div');
    backdrop.className = 'ai-backdrop';

    const drawer = document.createElement('aside');
    drawer.className = 'ai-drawer';
    drawer.setAttribute('role', 'dialog');
    drawer.setAttribute('aria-label', 'AI Facilitator');

    const header = document.createElement('div');
    header.className = 'ai-header';
    const titleWrap = document.createElement('div');
    const title = document.createElement('h3');
    title.className = 'ai-header-title';
    title.textContent = 'AI Facilitator';
    const sub = document.createElement('p');
    sub.className = 'ai-header-sub';
    sub.textContent = 'Async edits sync live & stay undoable for everyone';
    titleWrap.append(title, sub);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'ai-close-btn';
    closeBtn.textContent = '×';
    closeBtn.setAttribute('aria-label', 'Close AI Facilitator');
    closeBtn.addEventListener('click', close);
    header.append(titleWrap, closeBtn);

    const tabs = document.createElement('div');
    tabs.className = 'ai-tabs';
    const tabDefs = [
      { id: 'cluster', label: 'Cluster' },
      { id: 'diagram', label: 'Diagram' },
      { id: 'summarize', label: 'Summary' },
      { id: 'critique', label: 'Critique' },
      { id: 'voice', label: 'Voice' },
    ];
    const tabButtons = {};
    const panels = {};

    const body = document.createElement('div');
    body.className = 'ai-body';

    errorBoxEl = document.createElement('div');
    errorBoxEl.className = 'ai-error';
    errorBoxEl.hidden = true;

    function switchTab(id) {
      activeTab = id;
      showError('');
      for (const def of tabDefs) {
        tabButtons[def.id].classList.toggle('active', def.id === id);
        panels[def.id].hidden = def.id !== id;
      }
      if (id === 'cluster') updateSelectionSummary();
    }

    for (const def of tabDefs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ai-tab';
      btn.textContent = def.label;
      btn.addEventListener('click', () => switchTab(def.id));
      tabButtons[def.id] = btn;
      tabs.appendChild(btn);
    }

    // --- Tab 1: Cluster Sticky Notes ---
    const clusterPanel = document.createElement('div');
    clusterPanel.className = 'ai-panel';
    const clusterNote = document.createElement('p');
    clusterNote.className = 'ai-panel-note';
    clusterNote.textContent = 'Group selected sticky notes into colour-coded, labelled theme frames on the canvas.';

    selectionBoxEl = document.createElement('div');
    selectionBoxEl.className = 'ai-selection-box';

    const clusterGuideLabel = document.createElement('label');
    clusterGuideLabel.className = 'ai-label';
    clusterGuideLabel.textContent = 'Optional guidance';
    const clusterGuideInput = document.createElement('input');
    clusterGuideInput.type = 'text';
    clusterGuideInput.className = 'ai-input';
    clusterGuideInput.maxLength = 400;
    clusterGuideInput.placeholder = 'e.g. Group by user pain point vs quick win';

    clusterSubmitBtn = document.createElement('button');
    clusterSubmitBtn.type = 'button';
    clusterSubmitBtn.className = 'ai-submit-btn';
    clusterSubmitBtn.textContent = 'Cluster Selected Stickies';
    clusterSubmitBtn.addEventListener('click', async () => {
      if (isMyAiBusy()) return;
      const ids = getSelectedStickyIds();
      if (ids.length < 2) {
        showError('Select at least 2 sticky notes on the canvas first.');
        return;
      }
      showError('');
      isSubmitting = true;
      submitStartedAt = Date.now();
      syncRoleUI();
      try {
        const res = await api(`/api/boards/${encodeURIComponent(boardId)}/ai/cluster`, {
          method: 'POST',
          body: JSON.stringify({
            objectIds: ids,
            instructions: clusterGuideInput.value.trim(),
          }),
        });
        if (res?.job) upsertJob(res.job);
        clusterGuideInput.value = '';
        onToast('Clustering started in background...');
      } catch (err) {
        showError(err.message || 'Could not start clustering job.');
      } finally {
        isSubmitting = false;
        submitStartedAt = 0;
        syncRoleUI();
      }
    });
    clusterPanel.append(clusterNote, selectionBoxEl, clusterGuideLabel, clusterGuideInput, clusterSubmitBtn);
    panels.cluster = clusterPanel;

    // --- Tab 2: Text to Diagram ---
    const diagramPanel = document.createElement('div');
    diagramPanel.className = 'ai-panel';
    const diagramNote = document.createElement('p');
    diagramNote.className = 'ai-panel-note';
    diagramNote.textContent = 'Describe a system or workflow and Mirro will generate editable shapes and connector arrows.';

    const diagramPromptLabel = document.createElement('label');
    diagramPromptLabel.className = 'ai-label';
    diagramPromptLabel.textContent = 'Diagram description';
    const diagramTextarea = document.createElement('textarea');
    diagramTextarea.className = 'ai-textarea';
    diagramTextarea.maxLength = 1000;
    diagramTextarea.placeholder = 'Draw the architecture of a URL shortener with API gateway, Redis cache, and database.';

    const examples = document.createElement('div');
    examples.className = 'ai-examples';
    const examplePrompts = [
      { label: 'URL Shortener', text: 'Draw the architecture of a URL shortener with load balancer, API service, Redis cache, and SQL database' },
      { label: 'Auth Flow', text: 'Draw an OAuth login and JWT session refresh flow from browser client to API and database' },
      { label: 'Event Queue', text: 'Draw an async order processing system with checkout API, message queue, worker pool, email service, and DB' },
    ];
    for (const ex of examplePrompts) {
      const exBtn = document.createElement('button');
      exBtn.type = 'button';
      exBtn.className = 'ai-example-btn';
      exBtn.textContent = ex.label;
      exBtn.addEventListener('click', () => {
        diagramTextarea.value = ex.text;
        diagramTextarea.focus();
      });
      examples.appendChild(exBtn);
    }

    diagramSubmitBtn = document.createElement('button');
    diagramSubmitBtn.type = 'button';
    diagramSubmitBtn.className = 'ai-submit-btn';
    diagramSubmitBtn.textContent = 'Generate Diagram';
    diagramSubmitBtn.addEventListener('click', async () => {
      if (isMyAiBusy()) return;
      const prompt = diagramTextarea.value.trim();
      if (prompt.length < 4) {
        showError('Describe what diagram you want to generate (at least 4 characters).');
        return;
      }
      showError('');
      isSubmitting = true;
      submitStartedAt = Date.now();
      syncRoleUI();
      try {
        const res = await api(`/api/boards/${encodeURIComponent(boardId)}/ai/diagram`, {
          method: 'POST',
          body: JSON.stringify({ prompt }),
        });
        if (res?.job) upsertJob(res.job);
        onToast('Diagram generation started...');
      } catch (err) {
        showError(err.message || 'Could not start diagram generation.');
      } finally {
        isSubmitting = false;
        submitStartedAt = 0;
        syncRoleUI();
      }
    });
    diagramPanel.append(diagramNote, diagramPromptLabel, diagramTextarea, examples, diagramSubmitBtn);
    panels.diagram = diagramPanel;

    // --- Tab 3: Summarize Board ---
    const summaryPanel = document.createElement('div');
    summaryPanel.className = 'ai-panel';
    const summaryNote = document.createElement('p');
    summaryNote.className = 'ai-panel-note';
    summaryNote.textContent = 'Synthesize all notes and shapes on this board into themes, decisions, and actionable next steps.';

    const focusLabel = document.createElement('label');
    focusLabel.className = 'ai-label';
    focusLabel.textContent = 'Optional focus';
    const focusInput = document.createElement('input');
    focusInput.type = 'text';
    focusInput.className = 'ai-input';
    focusInput.maxLength = 300;
    focusInput.placeholder = 'e.g. Risks and owners for next sprint';

    summaryCanvasWrapEl = document.createElement('label');
    summaryCanvasWrapEl.className = 'ai-checkbox-row';
    summaryCanvasChk = document.createElement('input');
    summaryCanvasChk.type = 'checkbox';
    summaryCanvasChk.checked = canEdit;
    const chkText = document.createElement('span');
    chkText.textContent = 'Also add summary & action items onto canvas';
    summaryCanvasWrapEl.append(summaryCanvasChk, chkText);

    summarySubmitBtn = document.createElement('button');
    summarySubmitBtn.type = 'button';
    summarySubmitBtn.className = 'ai-submit-btn';
    summarySubmitBtn.textContent = 'Summarize Board';
    summarySubmitBtn.addEventListener('click', async () => {
      if (isMyAiBusy()) return;
      showError('');
      isSubmitting = true;
      submitStartedAt = Date.now();
      syncRoleUI();
      try {
        const res = await api(`/api/boards/${encodeURIComponent(boardId)}/ai/summarize`, {
          method: 'POST',
          body: JSON.stringify({
            focus: focusInput.value.trim(),
            addToCanvas: Boolean(canEdit && summaryCanvasChk.checked),
          }),
        });
        if (res?.job) upsertJob(res.job);
        onToast('Board summary started...');
      } catch (err) {
        showError(err.message || 'Could not start board summary.');
      } finally {
        isSubmitting = false;
        submitStartedAt = 0;
        syncRoleUI();
      }
    });
    summaryPanel.append(summaryNote, focusLabel, focusInput, summaryCanvasWrapEl, summarySubmitBtn);
    panels.summarize = summaryPanel;

    // --- Tab 4: Critique System Design ---
    const critiquePanel = document.createElement('div');
    critiquePanel.className = 'ai-panel';
    critiqueNoteEl = document.createElement('p');
    critiqueNoteEl.className = 'ai-panel-note';

    const critiqueFocusLabel = document.createElement('label');
    critiqueFocusLabel.className = 'ai-label';
    critiqueFocusLabel.textContent = 'Optional review focus';
    const critiqueFocusInput = document.createElement('input');
    critiqueFocusInput.type = 'text';
    critiqueFocusInput.className = 'ai-input';
    critiqueFocusInput.maxLength = 300;
    critiqueFocusInput.placeholder = 'e.g. Single points of failure, caching, security';

    const critiqueExamples = document.createElement('div');
    critiqueExamples.className = 'ai-examples';
    for (const label of ['Scalability', 'Reliability', 'Security']) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'ai-example-btn';
      chip.textContent = label;
      chip.addEventListener('click', () => {
        critiqueFocusInput.value = `Focus on ${label.toLowerCase()} risks and concrete fixes`;
        critiqueFocusInput.focus();
      });
      critiqueExamples.appendChild(chip);
    }

    critiqueSubmitBtn = document.createElement('button');
    critiqueSubmitBtn.type = 'button';
    critiqueSubmitBtn.className = 'ai-submit-btn';
    critiqueSubmitBtn.textContent = 'Critique System Design';
    critiqueSubmitBtn.addEventListener('click', async () => {
      if (isMyAiBusy()) return;
      if (!canComment) {
        showError('Commenter role or higher is required to run AI critique.');
        return;
      }
      showError('');
      isSubmitting = true;
      submitStartedAt = Date.now();
      syncRoleUI();
      try {
        const res = await api(`/api/boards/${encodeURIComponent(boardId)}/ai/critique`, {
          method: 'POST',
          body: JSON.stringify({ focus: critiqueFocusInput.value.trim() }),
        });
        if (res?.job) upsertJob(res.job);
        onToast('System design critique started...');
      } catch (err) {
        showError(err.message || 'Could not start design critique.');
      } finally {
        isSubmitting = false;
        submitStartedAt = 0;
        syncRoleUI();
      }
    });
    critiquePanel.append(critiqueNoteEl, critiqueFocusLabel, critiqueFocusInput, critiqueExamples, critiqueSubmitBtn);
    panels.critique = critiquePanel;

    // --- Tab 5: Voice to Sticky Notes ---
    const voicePanel = document.createElement('div');
    voicePanel.className = 'ai-panel';
    const voiceNote = document.createElement('p');
    voiceNote.className = 'ai-panel-note';
    voiceNote.textContent = 'Speak ideas or request a diagram. Auto mode turns diagram requests into editable shapes and arrows, and ideas into sticky notes.';

    const voiceControls = document.createElement('div');
    voiceControls.className = 'ai-voice-row';
    voiceRecordBtn = document.createElement('button');
    voiceRecordBtn.type = 'button';
    voiceRecordBtn.className = 'ai-voice-btn';
    voiceRecordBtn.textContent = 'Record Voice';
    voiceRecordBtn.addEventListener('click', toggleVoiceRecording);
    voiceStatusEl = document.createElement('span');
    voiceStatusEl.className = 'ai-voice-status';
    voiceControls.append(voiceRecordBtn, voiceStatusEl);

    const voiceModeLabel = document.createElement('label');
    voiceModeLabel.className = 'ai-label';
    voiceModeLabel.textContent = 'Output type';
    const voiceModeSelect = document.createElement('select');
    voiceModeSelect.className = 'ai-input';
    for (const opt of [
      { value: 'auto', label: 'Auto (detect diagram or sticky notes)' },
      { value: 'diagram', label: 'Diagram (shapes & connectors)' },
      { value: 'sticky', label: 'Sticky notes' },
    ]) {
      const optionEl = document.createElement('option');
      optionEl.value = opt.value;
      optionEl.textContent = opt.label;
      voiceModeSelect.appendChild(optionEl);
    }

    const voiceTranscriptLabel = document.createElement('label');
    voiceTranscriptLabel.className = 'ai-label';
    voiceTranscriptLabel.textContent = 'Transcript (live or editable)';
    voiceTranscriptEl = document.createElement('textarea');
    voiceTranscriptEl.className = 'ai-textarea';
    voiceTranscriptEl.maxLength = 6000;
    voiceTranscriptEl.placeholder = 'e.g. "Create a sequence diagram for WhatsApp last seen" or "Add Redis cache, improve onboarding, rate limit login"';

    const voiceGuideLabel = document.createElement('label');
    voiceGuideLabel.className = 'ai-label';
    voiceGuideLabel.textContent = 'Optional hint';
    const voiceGuideInput = document.createElement('input');
    voiceGuideInput.type = 'text';
    voiceGuideInput.className = 'ai-input';
    voiceGuideInput.maxLength = 300;
    voiceGuideInput.placeholder = 'e.g. Include Redis cache and WebSocket gateway';

    voiceSubmitBtn = document.createElement('button');
    voiceSubmitBtn.type = 'button';
    voiceSubmitBtn.className = 'ai-submit-btn';
    voiceSubmitBtn.textContent = 'Create from Voice';
    voiceSubmitBtn.addEventListener('click', async () => {
      if (isMyAiBusy()) return;
      if (!canEdit) {
        showError('Editor role is required to create items from voice.');
        return;
      }
      if (isRecording) stopVoiceRecording();
      const transcript = voiceTranscriptEl.value.trim();
      if (!transcript && !recordedAudioBase64) {
        showError('Record a voice clip or enter a short transcript first.');
        return;
      }
      showError('');
      isSubmitting = true;
      submitStartedAt = Date.now();
      syncRoleUI();
      try {
        const payload = {
          transcript,
          instructions: voiceGuideInput.value.trim(),
          mode: voiceModeSelect.value || 'auto',
        };
        if (!transcript && recordedAudioBase64) {
          payload.audioBase64 = recordedAudioBase64;
          payload.mimeType = recordedMimeType || 'audio/webm';
        }
        const res = await api(`/api/boards/${encodeURIComponent(boardId)}/ai/voice`, {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        if (res?.job) upsertJob(res.job);
        recordedAudioBase64 = '';
        voiceTranscriptEl.value = '';
        voiceGuideInput.value = '';
        if (voiceStatusEl) voiceStatusEl.textContent = '';
        onToast(payload.mode === 'diagram' ? 'Creating diagram from voice...' : 'Processing voice request...');
      } catch (err) {
        showError(err.message || 'Could not process voice request.');
      } finally {
        isSubmitting = false;
        submitStartedAt = 0;
        syncRoleUI();
      }
    });
    voicePanel.append(
      voiceNote,
      voiceControls,
      voiceModeLabel,
      voiceModeSelect,
      voiceTranscriptLabel,
      voiceTranscriptEl,
      voiceGuideLabel,
      voiceGuideInput,
      voiceSubmitBtn,
    );
    panels.voice = voicePanel;

    const sectionHead = document.createElement('div');
    sectionHead.className = 'ai-section-head';
    const sectionTitle = document.createElement('h4');
    sectionTitle.className = 'ai-section-title';
    sectionTitle.textContent = 'Recent AI Runs';
    const refreshBtn = document.createElement('button');
    refreshBtn.type = 'button';
    refreshBtn.className = 'ai-refresh-btn';
    refreshBtn.textContent = 'Refresh';
    refreshBtn.addEventListener('click', loadJobs);
    sectionHead.append(sectionTitle, refreshBtn);

    jobsListEl = document.createElement('div');
    jobsListEl.className = 'ai-jobs-list';

    body.append(
      clusterPanel,
      diagramPanel,
      summaryPanel,
      critiquePanel,
      voicePanel,
      errorBoxEl,
      sectionHead,
      jobsListEl,
    );
    drawer.append(header, tabs, body);
    backdrop.appendChild(drawer);
    document.body.appendChild(backdrop);

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) close();
    });
    document.addEventListener('keydown', onKeyDown);

    backdropEl = backdrop;
    switchTab(activeTab);
    syncRoleUI();
    renderJobs();
    loadJobs();
  }

  return {
    open,
    close,
    setRole,
    loadJobs,
    handleWsEvent,
    updateSelectionSummary,
    noteLocalEdit,
    hasAnyUndoableAiJob,
    hasAnyRedoableAiJob,
    tryUndoLatestAi,
    tryRedoLatestAi,
  };
}
