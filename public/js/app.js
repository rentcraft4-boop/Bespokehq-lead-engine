// Main Application Controller for SHIFT AI Lead Generator

document.addEventListener('DOMContentLoaded', () => {
  // App State
  const state = {
    leads: [],
    stats: {},
    filterStatus: 'ALL',
    filterTier: 'ALL',
    filterContactType: 'ALL',
    filterChannel: 'ALL',
    searchQuery: '',
    sortBy: 'updatedAt',
    sortOrder: 'desc',
    currentPitchLead: null,
    activePitchChannel: 'coldEmail',
    settings: {},
    lmStudioStatus: { connected: false }
  };

  // DOM Elements
  const leadsTbody = document.getElementById('leads-tbody');
  const emptyState = document.getElementById('table-empty-state');
  const searchInput = document.getElementById('lead-search');
  const btnClearSearch = document.getElementById('btn-clear-search');
  const filterTierSelect = document.getElementById('filter-tier');
  const filterContactTypeSelect = document.getElementById('filter-contact-type');
  const filterSortBySelect = document.getElementById('filter-sort-by');
  const toggleAutopilot = document.getElementById('toggle-autopilot');
  const lmStudioIndicator = document.getElementById('lm-studio-status');
  const lmStatusText = document.getElementById('lm-status-text');

  // Stat Counter Elements
  const statTotal = document.getElementById('stat-total-count');
  const statHot = document.getElementById('stat-hot-count');
  const statReview = document.getElementById('stat-review-count');
  const statOutreach = document.getElementById('stat-outreach-count');
  const statReplied = document.getElementById('stat-replied-count');
  const statFollowups = document.getElementById('stat-followup-count');

  // Tab Badge Elements
  const countTabAll = document.getElementById('count-tab-all');
  const countTabReview = document.getElementById('count-tab-review');
  const countTabSent = document.getElementById('count-tab-sent');
  const countTabWarm = document.getElementById('count-tab-warm');
  const countTabWon = document.getElementById('count-tab-won');
  const countTabArchived = document.getElementById('count-tab-archived');

  // Modals
  const modalPitch = document.getElementById('modal-pitch');
  const modalQuickUrl = document.getElementById('modal-quick-url');
  const modalDiscoverNiche = document.getElementById('modal-discover-niche');
  const modalImportCsv = document.getElementById('modal-import-csv');
  const modalSettings = document.getElementById('modal-settings');

  // --- INITIALIZATION ---
  async function init() {
    setupEventListeners();
    await checkLMStudioHealth();
    await loadSettings();
    await loadLeads();
    await updateAutopilotLiveBanner();

    // Heartbeat every 15s for LM Studio status
    setInterval(checkLMStudioHealth, 15000);

    // Heartbeat every 6s for live Autopilot Lead Hunter status
    setInterval(updateAutopilotLiveBanner, 6000);
  }

  // --- DATA LOADING & RENDERING ---
  async function loadLeads() {
    try {
      const params = {
        status: state.filterStatus,
        tier: state.filterTier,
        contactType: state.filterContactType,
        search: state.searchQuery,
        sortBy: state.sortBy,
        sortOrder: state.sortBy === 'companyName' ? 'asc' : 'desc'
      };

      const res = await api.getLeads(params);
      if (res.ok) {
        state.leads = res.leads || [];
        state.stats = res.stats || {};
        renderStats();
        renderTable();
      }
    } catch (err) {
      showToast('Error loading leads: ' + err.message, 'error');
    }
  }

  function renderStats() {
    const s = state.stats;
    if (statTotal) statTotal.textContent = s.total || 0;
    if (statHot) statHot.textContent = s.hot || 0;
    if (statReview) statReview.textContent = s.reviewNeeded || 0;
    if (statOutreach) statOutreach.textContent = s.outreachSent || 0;
    if (statReplied) statReplied.textContent = (s.replied || 0) + (s.won || 0);
    if (statFollowups) statFollowups.textContent = (s.outreachSent || 0);

    // Tab badges
    if (countTabAll) countTabAll.textContent = s.total || 0;
    if (countTabReview) countTabReview.textContent = s.reviewNeeded || 0;
    if (countTabSent) countTabSent.textContent = s.outreachSent || 0;
    if (countTabWarm) countTabWarm.textContent = s.replied || 0;
    if (countTabWon) countTabWon.textContent = s.won || 0;
    if (countTabArchived) countTabArchived.textContent = s.archived || 0;
  }

  function renderTable() {
    leadsTbody.innerHTML = '';

    if (!state.leads || state.leads.length === 0) {
      emptyState.style.display = 'block';
      return;
    }

    emptyState.style.display = 'none';

    state.leads.forEach(lead => {
      const tr = document.createElement('tr');

      // 1. Company & Website Cell
      const companyHtml = `
        <div class="company-cell">
          <span class="company-title">${escapeHtml(lead.companyName || 'Untitled')}</span>
          ${lead.website ? `<a href="${lead.website}" target="_blank" class="company-link">🔗 ${formatDomain(lead.website)}</a>` : '<span class="company-meta">No URL</span>'}
          <span class="company-meta">${escapeHtml(lead.niche || 'Business')} • ${escapeHtml(lead.location || 'UK')}</span>
        </div>
      `;

      // 2. Tech Stack & Speed
      const techTags = (lead.techStack || []).map(t => `<span class="tag-cms">${escapeHtml(t)}</span>`).join('');
      let speedClass = 'speed-medium';
      if (lead.ttfbMs > 2500) speedClass = 'speed-slow';
      else if (lead.ttfbMs > 0 && lead.ttfbMs < 1200) speedClass = 'speed-fast';

      const speedHtml = lead.ttfbMs ? `<span class="tag-speed ${speedClass}">${(lead.ttfbMs / 1000).toFixed(1)}s load</span>` : '';
      const techCellHtml = `
        <div class="tech-tag-list">${techTags || '<span class="tag-cms">Web Prospect</span>'}</div>
        ${speedHtml}
      `;

      // 3. Direct Contacts Cell
      let contactsHtml = '<div class="contact-list">';
      if (lead.contactPerson) {
        contactsHtml += `<span class="contact-item" style="font-weight:600; color:#fff;">👤 ${escapeHtml(lead.contactPerson)}</span>`;
      }
      if (lead.email) {
        contactsHtml += `<a href="mailto:${lead.email}" class="contact-item" style="color:var(--accent);">✉️ ${escapeHtml(lead.email)}</a>`;
      }
      if (lead.phone) {
        const cleanPhone = lead.phone.replace(/[^0-9+]/g, '');
        contactsHtml += `<a href="tel:${cleanPhone}" class="contact-item" style="color:#38bdf8;">📞 ${escapeHtml(lead.phone)}</a>`;
      }
      if (lead.linkedIn) {
        contactsHtml += `<a href="${lead.linkedIn}" target="_blank" class="contact-item">💼 LinkedIn</a>`;
      }
      if (lead.contactFormUrl) {
        contactsHtml += `<a href="${lead.contactFormUrl}" target="_blank" class="contact-item">📝 Contact Form</a>`;
      }
      if (!lead.email && !lead.phone && !lead.linkedIn && !lead.contactFormUrl) {
        contactsHtml += `<span style="color:var(--text-muted); font-size:11px;">No direct contacts scraped</span>`;
      }
      contactsHtml += '</div>';

      // 4. Lead Score Cell
      let tierClass = 'tier-warm';
      let tierIcon = '⚡';
      if (lead.leadScore >= 80 || lead.leadTier === 'HOT') {
        tierClass = 'tier-hot';
        tierIcon = '🔥';
      } else if (lead.leadScore < 50 || lead.leadTier === 'COLD') {
        tierClass = 'tier-cold';
        tierIcon = '❄️';
      }

      const scoreHtml = `
        <span class="score-badge ${tierClass}">
          ${tierIcon} ${lead.leadScore || 50}/100
        </span>
      `;

      // 5. Status Select Cell
      const statusClass = getStatusClass(lead.status);
      const statusHtml = `
        <select class="status-select ${statusClass}" data-lead-id="${lead.id}">
          <option value="Review Needed" ${lead.status === 'Review Needed' || lead.status === 'Discovered' ? 'selected' : ''}>📋 Review Needed</option>
          <option value="Outreach Sent" ${lead.status === 'Outreach Sent' ? 'selected' : ''}>✉️ Outreach Sent</option>
          <option value="Replied / Warm" ${lead.status === 'Replied / Warm' ? 'selected' : ''}>🔥 Replied / Warm</option>
          <option value="Meeting Booked" ${lead.status === 'Meeting Booked' ? 'selected' : ''}>📅 Meeting Booked</option>
          <option value="Won / Closed" ${lead.status === 'Won / Closed' ? 'selected' : ''}>🏆 Won / Closed</option>
          <option value="Not Interested / Lost" ${lead.status === 'Not Interested / Lost' ? 'selected' : ''}>📁 Not Interested</option>
        </select>
      `;

      // 6. Dates
      const lastContactText = lead.lastContactDate ? formatDate(lead.lastContactDate) : 'Not contacted';
      const followUpHtml = lead.nextFollowUpDate ? `<div style="font-size:11px; color:var(--accent-purple); margin-top:2px;">Follow-up: ${lead.nextFollowUpDate}</div>` : '';
      const datesHtml = `
        <div style="font-size:11.5px; color:var(--text-secondary);">${lastContactText}</div>
        ${followUpHtml}
      `;

      // 7. Actions Cell
      const actionsHtml = `
        <div class="row-actions">
          <button class="btn-table-action primary-pitch btn-open-pitch" data-lead-id="${lead.id}" title="Review Pitch & Ammunition">
            🎯 Pitch
          </button>
          <button class="btn-table-action btn-rescore" data-lead-id="${lead.id}" title="Re-score with LM Studio">
            ⚡
          </button>
          <button class="btn-table-action btn-delete-lead" data-lead-id="${lead.id}" title="Delete Lead">
            🗑️
          </button>
        </div>
      `;

      tr.innerHTML = `
        <td>${companyHtml}</td>
        <td>${techCellHtml}</td>
        <td>${contactsHtml}</td>
        <td>${scoreHtml}</td>
        <td>${statusHtml}</td>
        <td>${datesHtml}</td>
        <td>${actionsHtml}</td>
      `;

      leadsTbody.appendChild(tr);
    });
  }

  // --- PITCH MODAL LOGIC ---
  function openPitchModal(lead) {
    state.currentPitchLead = lead;
    state.activePitchChannel = 'coldEmail';

    document.getElementById('pitch-modal-company').textContent = lead.companyName || 'Prospect';
    const urlEl = document.getElementById('pitch-modal-url');
    urlEl.textContent = lead.website || 'No Website';
    urlEl.href = lead.website || '#';

    document.getElementById('pitch-modal-stack').textContent = (lead.techStack || []).join(', ') || 'N/A';
    document.getElementById('pitch-modal-speed').textContent = lead.ttfbMs ? `${(lead.ttfbMs / 1000).toFixed(2)}s TTFB` : 'N/A';
    const planEl = document.getElementById('pitch-modal-plan');
    if (planEl) {
      const planNames = { plan1: 'Plan #1 · Website & Care', plan2: 'Plan #2 · Social Engine', plan3: 'Plan #3 · Creative Suite' };
      planEl.textContent = planNames[lead.recommendedPlan] || '';
    }

    const scoreEl = document.getElementById('pitch-modal-score');
    scoreEl.textContent = `Score: ${lead.leadScore || 50}/100`;
    scoreEl.className = `score-badge ${lead.leadScore >= 80 ? 'tier-hot' : lead.leadScore >= 50 ? 'tier-warm' : 'tier-cold'}`;

    // Issues list
    const issuesListEl = document.getElementById('pitch-modal-issues-list');
    issuesListEl.innerHTML = '';
    const issues = lead.issuesDetected || ['Template bloat', 'Opportunity for hand-coded 48hr overhaul'];
    issues.forEach(iss => {
      const li = document.createElement('li');
      li.textContent = iss;
      issuesListEl.appendChild(li);
    });

    // Notes
    document.getElementById('pitch-input-notes').value = lead.notes || '';

    // Reset pitch tabs
    document.querySelectorAll('.pitch-tab-btn').forEach(b => b.classList.remove('active'));
    const defaultTab = document.querySelector('.pitch-tab-btn[data-channel="coldEmail"]');
    if (defaultTab) defaultTab.classList.add('active');

    renderPitchChannelContent();
    modalPitch.style.display = 'flex';
  }

  function renderPitchChannelContent() {
    const lead = state.currentPitchLead;
    if (!lead) return;

    const channel = state.activePitchChannel;
    const subjectGroup = document.getElementById('email-subject-group');
    const subjectInput = document.getElementById('pitch-input-subject');
    const bodyInput = document.getElementById('pitch-input-body');
    const charCounter = document.getElementById('char-counter');
    const channelLabel = document.getElementById('pitch-content-label');

    const pitches = lead.pitches || {};

    if (channel === 'coldEmail') {
      subjectGroup.style.display = 'flex';
      subjectInput.value = pitches.coldEmail?.subject || `Quick question regarding ${lead.companyName}'s website`;
      bodyInput.value = pitches.coldEmail?.body || '';
      channelLabel.textContent = 'Cold Email Body:';
    } else {
      subjectGroup.style.display = 'none';
      if (channel === 'contactForm') {
        bodyInput.value = pitches.contactForm || '';
        channelLabel.textContent = 'Contact Form Message (<450 chars):';
      } else if (channel === 'linkedIn') {
        bodyInput.value = pitches.linkedIn || '';
        channelLabel.textContent = 'LinkedIn Connection Note:';
      } else if (channel === 'redditDm') {
        bodyInput.value = pitches.redditDm || '';
        channelLabel.textContent = 'Reddit Direct Message:';
      } else if (channel === 'nextDoorDm') {
        bodyInput.value = pitches.nextDoorDm || '';
        channelLabel.textContent = 'NextDoor Local Message:';
      }
    }

    charCounter.textContent = `${bodyInput.value.length} characters`;
  }

  // --- EVENT LISTENERS ---
  function setupEventListeners() {
    // Search input
    searchInput.addEventListener('input', (e) => {
      state.searchQuery = e.target.value;
      btnClearSearch.style.display = state.searchQuery ? 'block' : 'none';
      debounce(loadLeads, 250)();
    });

    btnClearSearch.addEventListener('click', () => {
      searchInput.value = '';
      state.searchQuery = '';
      btnClearSearch.style.display = 'none';
      loadLeads();
    });

    // Filter Tabs
    document.querySelectorAll('.filter-tabs .tab-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        document.querySelectorAll('.filter-tabs .tab-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        state.filterStatus = btn.getAttribute('data-status');
        loadLeads();
      });
    });

    // Dropdowns
    if (filterContactTypeSelect) {
      filterContactTypeSelect.addEventListener('change', (e) => {
        state.filterContactType = e.target.value;
        loadLeads();
      });
    }

    if (filterTierSelect) {
      filterTierSelect.addEventListener('change', (e) => {
        state.filterTier = e.target.value;
        loadLeads();
      });
    }

    if (filterSortBySelect) {
      filterSortBySelect.addEventListener('change', (e) => {
        state.sortBy = e.target.value;
        loadLeads();
      });
    }

    // Clear All Leads
    const btnClearAll = document.getElementById('btn-clear-all-leads');
    if (btnClearAll) {
      btnClearAll.addEventListener('click', async () => {
        if (confirm('Clear all leads from the sheet and start fresh?')) {
          await api.clearAllLeads();
          showToast('Sheet cleared!', 'info');
          await loadLeads();
        }
      });
    }

    // Table Delegated Actions
    leadsTbody.addEventListener('click', async (e) => {
      const target = e.target.closest('button');
      if (!target) return;

      const leadId = target.getAttribute('data-lead-id');
      if (!leadId) return;

      // 1. Open Pitch
      if (target.classList.contains('btn-open-pitch')) {
        const lead = state.leads.find(l => l.id === leadId);
        if (lead) openPitchModal(lead);
      }

      // 2. Re-Score with LM Studio
      if (target.classList.contains('btn-rescore')) {
        target.textContent = '⏳';
        target.disabled = true;
        showToast('Running AI Audit & Scoring with LM Studio...', 'info');
        try {
          const res = await api.auditAndScore(leadId);
          if (res.ok) {
            showToast(`Scored lead: ${res.lead.leadScore}/100 (${res.lead.leadTier})`, 'success');
            await loadLeads();
          } else {
            showToast('Scoring failed: ' + res.error, 'error');
          }
        } catch (err) {
          showToast('Error scoring lead: ' + err.message, 'error');
        } finally {
          target.textContent = '⚡';
          target.disabled = false;
        }
      }

      // 3. Delete Lead
      if (target.classList.contains('btn-delete-lead')) {
        if (confirm('Delete this prospect from your lead sheet?')) {
          await api.deleteLead(leadId);
          showToast('Lead deleted', 'info');
          await loadLeads();
        }
      }
    });

    // Table Status Change
    leadsTbody.addEventListener('change', async (e) => {
      if (e.target.classList.contains('status-select')) {
        const leadId = e.target.getAttribute('data-lead-id');
        const newStatus = e.target.value;
        await api.updateLead(leadId, { status: newStatus });
        showToast(`Status updated to ${newStatus}`, 'success');
        e.target.className = `status-select ${getStatusClass(newStatus)}`;
        loadLeads();
      }
    });

    // Pitch Modal Tabs
    document.querySelectorAll('.pitch-tab-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.pitch-tab-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        state.activePitchChannel = btn.getAttribute('data-channel');
        renderPitchChannelContent();
      });
    });

    // Pitch Input live counter
    document.getElementById('pitch-input-body').addEventListener('input', (e) => {
      document.getElementById('char-counter').textContent = `${e.target.value.length} characters`;
    });

    // Copy Pitch Button
    document.getElementById('btn-copy-pitch').addEventListener('click', () => {
      const bodyText = document.getElementById('pitch-input-body').value;
      const subjectText = document.getElementById('pitch-input-subject').value;
      const textToCopy = state.activePitchChannel === 'coldEmail' 
        ? `Subject: ${subjectText}\n\n${bodyText}` 
        : bodyText;

      navigator.clipboard.writeText(textToCopy).then(() => {
        showToast('📋 Pitch copied to clipboard!', 'success');
      });
    });

    // Copy & Open Target Channel Link Button
    document.getElementById('btn-open-target-channel').addEventListener('click', () => {
      const lead = state.currentPitchLead;
      if (!lead) return;

      const bodyText = document.getElementById('pitch-input-body').value;
      const subjectText = document.getElementById('pitch-input-subject').value;
      const textToCopy = state.activePitchChannel === 'coldEmail' 
        ? `Subject: ${subjectText}\n\n${bodyText}` 
        : bodyText;

      navigator.clipboard.writeText(textToCopy).then(() => {
        showToast('📋 Pitch copied! Opening target page...', 'success');
      });

      let targetUrl = lead.website;
      if (state.activePitchChannel === 'linkedIn' && lead.linkedIn) {
        targetUrl = lead.linkedIn;
      } else if (state.activePitchChannel === 'redditDm' && lead.redditUser) {
        targetUrl = `https://www.reddit.com/message/compose/?to=${lead.redditUser.replace('u/', '')}&subject=${encodeURIComponent('Quick question')}&message=${encodeURIComponent(bodyText)}`;
      } else if (state.activePitchChannel === 'contactForm' && lead.contactFormUrl) {
        targetUrl = lead.contactFormUrl;
      }

      if (targetUrl) {
        window.open(targetUrl, '_blank');
      }
    });

    // Dispatch / Send Outreach from Connected Account
    document.getElementById('btn-dispatch-email').addEventListener('click', async () => {
      if (!state.currentPitchLead) return;
      const btn = document.getElementById('btn-dispatch-email');
      btn.disabled = true;
      btn.textContent = '⏳ Sending...';

      const subject = document.getElementById('pitch-input-subject').value;
      const body = document.getElementById('pitch-input-body').value;
      const notes = document.getElementById('pitch-input-notes').value;

      try {
        const channelName = state.activePitchChannel === 'coldEmail' ? 'Email' :
          state.activePitchChannel === 'contactForm' ? 'Contact Form' :
          state.activePitchChannel === 'linkedIn' ? 'LinkedIn' :
          state.activePitchChannel === 'redditDm' ? 'Reddit' : 'NextDoor';

        const res = await api.sendOutreach(state.currentPitchLead.id, {
          channel: channelName,
          subject,
          body
        });

        // Also save any notes update
        await api.updateLead(state.currentPitchLead.id, { notes });

        if (res.ok) {
          if (res.result?.mailtoUrl) {
            window.location.href = res.result.mailtoUrl;
          }
          showToast(`Outreach recorded via ${channelName}! Lead marked as Sent.`, 'success');
          modalPitch.style.display = 'none';
          await loadLeads();
        } else {
          showToast('Failed to dispatch outreach: ' + res.error, 'error');
        }
      } catch (err) {
        showToast('Error dispatching outreach: ' + err.message, 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = '✉️ Send from My Account';
      }
    });

    // Regenerate Pitch with LM Studio
    document.getElementById('btn-regenerate-pitch').addEventListener('click', async () => {
      if (!state.currentPitchLead) return;
      const btn = document.getElementById('btn-regenerate-pitch');
      btn.disabled = true;
      btn.textContent = '🤖 Thinking (LM Studio)...';

      try {
        const res = await api.auditAndScore(state.currentPitchLead.id);
        if (res.ok) {
          state.currentPitchLead = res.lead;
          renderPitchChannelContent();
          showToast('Regenerated fresh pitches with LM Studio!', 'success');
          await loadLeads();
        }
      } catch (err) {
        showToast('Regeneration failed: ' + err.message, 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = '🤖 Regenerate (LM Studio)';
      }
    });

    // Autopilot Toggle
    toggleAutopilot.addEventListener('change', async (e) => {
      const enabled = e.target.checked;
      await api.saveSettings({ autopilotEnabled: enabled });
      showToast(enabled ? '⚡ Autopilot ACTIVATED! Processing leads...' : 'Autopilot switched to Manual Review Mode.', enabled ? 'success' : 'info');
      if (enabled) {
        runAutopilotBatch();
      }
    });

    document.getElementById('btn-run-autopilot-batch').addEventListener('click', () => {
      runAutopilotBatch();
    });

    // --- MODALS OPEN/CLOSE ---
    document.querySelectorAll('.btn-close-modal').forEach(btn => {
      btn.addEventListener('click', () => {
        const targetId = btn.getAttribute('data-close');
        if (targetId) {
          document.getElementById(targetId).style.display = 'none';
        }
      });
    });

    // Quick URL Modal
    document.getElementById('btn-quick-url').addEventListener('click', () => {
      document.getElementById('quick-input-url').value = '';
      modalQuickUrl.style.display = 'flex';
    });
    const btnEmptyUrl = document.getElementById('btn-empty-url');
    if (btnEmptyUrl) {
      btnEmptyUrl.addEventListener('click', () => {
        document.getElementById('quick-input-url').value = '';
        modalQuickUrl.style.display = 'flex';
      });
    }

    document.getElementById('btn-submit-quick-url').addEventListener('click', async () => {
      const url = document.getElementById('quick-input-url').value.trim();
      const company = document.getElementById('quick-input-company').value.trim();
      const niche = document.getElementById('quick-input-niche').value.trim();

      if (!url) return showToast('Please enter a website URL', 'error');

      const btn = document.getElementById('btn-submit-quick-url');
      btn.disabled = true;
      btn.textContent = '🔍 Inspecting Site & Generating Pitches...';

      try {
        const res = await api.discoverUrl({ url, companyName: company, niche });
        if (res.ok) {
          showToast(`Successfully audited and scored ${res.lead.companyName}!`, 'success');
          modalQuickUrl.style.display = 'none';
          await loadLeads();
          openPitchModal(res.lead);
        } else {
          showToast('Audit failed: ' + res.error, 'error');
        }
      } catch (err) {
        showToast('Error auditing URL: ' + err.message, 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = '🔍 Audit & Score Lead';
      }
    });

    // Niche Discovery Modal
    document.getElementById('btn-discover-niche').addEventListener('click', () => {
      modalDiscoverNiche.style.display = 'flex';
    });
    const btnEmptyNiche = document.getElementById('btn-empty-niche');
    if (btnEmptyNiche) {
      btnEmptyNiche.addEventListener('click', () => {
        modalDiscoverNiche.style.display = 'flex';
      });
    }

    document.querySelectorAll('.quick-chips .btn-chip').forEach(chip => {
      chip.addEventListener('click', () => {
        const nicheVal = chip.getAttribute('data-niche');
        const locVal = chip.getAttribute('data-loc');
        if (nicheVal) {
          const nicheInput = document.getElementById('niche-input-niche');
          if (nicheInput) nicheInput.value = nicheVal;
        }
        if (locVal) {
          const locInput = document.getElementById('niche-input-location');
          if (locInput) locInput.value = locVal;
        }
      });
    });

    document.getElementById('btn-submit-discover-niche').addEventListener('click', async () => {
      const niche = document.getElementById('niche-input-niche').value.trim();
      const location = document.getElementById('niche-input-location').value.trim();
      const limit = parseInt(document.getElementById('niche-input-limit').value, 10) || 15;
      const contactFilter = document.getElementById('niche-input-contact-filter')?.value || 'any';

      if (!niche || !location) return showToast('Please provide both Niche and Location', 'error');

      const btn = document.getElementById('btn-submit-discover-niche');
      btn.disabled = true;
      btn.textContent = '🚀 Scraping & Auditing Targets...';

      try {
        const res = await api.discoverNiche({ niche, location, limit, contactFilter });
        if (res.ok) {
          showToast(`✅ Discovered and audited ${res.createdCount} prospects!`, 'success');
          modalDiscoverNiche.style.display = 'none';
          await loadLeads();
        } else {
          showToast('Discovery error: ' + res.error, 'error');
        }
      } catch (err) {
        showToast('Discovery failed: ' + err.message, 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = '🚀 Start Lead Discovery';
      }
    });

    // CSV Import Modal
    document.getElementById('btn-import-csv').addEventListener('click', () => {
      modalImportCsv.style.display = 'flex';
    });

    document.getElementById('csv-file-input').addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (file) {
        const reader = new FileReader();
        reader.onload = (evt) => {
          document.getElementById('csv-text-input').value = evt.target.result;
        };
        reader.readAsText(file);
      }
    });

    document.getElementById('btn-submit-import-csv').addEventListener('click', async () => {
      const text = document.getElementById('csv-text-input').value.trim();
      if (!text) return showToast('Please select a CSV file or paste CSV text', 'error');

      const res = await api.importCsv(text);
      if (res.ok) {
        showToast(`Imported ${res.count} leads successfully!`, 'success');
        modalImportCsv.style.display = 'none';
        await loadLeads();
      } else {
        showToast('CSV import failed: ' + res.error, 'error');
      }
    });

    // JSON Backup Modal
    const modalBackupJson = document.getElementById('modal-backup-json');
    const btnBackupJson = document.getElementById('btn-backup-json');
    if (btnBackupJson) {
      btnBackupJson.addEventListener('click', () => {
        modalBackupJson.style.display = 'flex';
      });
    }

    const btnDownloadJson = document.getElementById('btn-download-json-backup');
    if (btnDownloadJson) {
      btnDownloadJson.addEventListener('click', () => {
        window.location.href = '/api/backup/json';
        showToast('📥 Downloading full JSON backup...', 'info');
      });
    }

    const btnDownloadCsv = document.getElementById('btn-download-csv-export');
    if (btnDownloadCsv) {
      btnDownloadCsv.addEventListener('click', () => {
        window.location.href = '/api/export';
        showToast('📊 Exporting leads CSV...', 'info');
      });
    }

    // JSON file input reader
    const jsonFileInput = document.getElementById('json-file-input');
    if (jsonFileInput) {
      jsonFileInput.addEventListener('change', (e) => {
        const file = e.target.files[0];
        if (file) {
          const reader = new FileReader();
          reader.onload = (evt) => {
            document.getElementById('json-text-input').value = evt.target.result;
          };
          reader.readAsText(file);
        }
      });
    }

    // JSON Restore submit
    const btnRestoreJson = document.getElementById('btn-submit-restore-json');
    if (btnRestoreJson) {
      btnRestoreJson.addEventListener('click', async () => {
        const jsonText = document.getElementById('json-text-input').value.trim();
        const mode = document.getElementById('json-restore-mode').value;

        if (!jsonText) return showToast('Please select a JSON backup file or paste JSON data', 'error');

        btnRestoreJson.disabled = true;
        btnRestoreJson.textContent = '📂 Restoring...';

        try {
          const res = await api.restoreJson(jsonText, mode);
          if (res.ok) {
            showToast(`✅ Successfully restored! Total leads in sheet: ${res.result?.total || 0}`, 'success');
            modalBackupJson.style.display = 'none';
            document.getElementById('json-text-input').value = '';
            await loadLeads();
          } else {
            showToast('Restore failed: ' + res.error, 'error');
          }
        } catch (err) {
          showToast('JSON restore error: ' + err.message, 'error');
        } finally {
          btnRestoreJson.disabled = false;
          btnRestoreJson.textContent = '📂 Restore JSON Leads';
        }
      });
    }

    // CSV Export Button
    const btnExportCsv = document.getElementById('btn-export-csv');
    if (btnExportCsv) {
      btnExportCsv.addEventListener('click', () => {
        window.location.href = '/api/export';
        showToast('Exporting leads CSV...', 'info');
      });
    }

    // Settings Modal
    document.getElementById('btn-open-settings').addEventListener('click', async () => {
      await loadSettings();
      await populateSettingsModal();
      modalSettings.style.display = 'flex';
    });
    lmStudioIndicator.addEventListener('click', async () => {
      await loadSettings();
      await populateSettingsModal();
      modalSettings.style.display = 'flex';
    });

    // Test Email Send Button
    document.getElementById('btn-test-email-send').addEventListener('click', async () => {
      const toEmail = document.getElementById('settings-test-email-target').value.trim();
      if (!toEmail) return showToast('Please enter an email to receive the test message', 'error');

      const btn = document.getElementById('btn-test-email-send');
      btn.disabled = true;
      btn.textContent = '⏳ Sending Test...';

      const smtp = {
        host: document.getElementById('settings-smtp-host').value.trim(),
        port: document.getElementById('settings-smtp-port').value.trim(),
        user: document.getElementById('settings-smtp-user').value.trim(),
        pass: document.getElementById('settings-smtp-pass').value.trim(),
        fromEmail: document.getElementById('settings-from-email').value.trim()
      };

      try {
        const res = await api.testEmail(toEmail, smtp);
        if (res.ok) {
          showToast(`✅ Test email successfully sent from your account to ${toEmail}!`, 'success');
        } else {
          showToast('❌ Email failed: ' + res.error, 'error');
        }
      } catch (err) {
        showToast('Email send error: ' + err.message, 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = '📨 Send Test Email';
      }
    });

    document.getElementById('btn-test-lmstudio').addEventListener('click', async () => {
      const btn = document.getElementById('btn-test-lmstudio');
      btn.disabled = true;
      btn.textContent = '🔌 Testing...';
      const status = await checkLMStudioHealth();
      if (status.connected) {
        showToast(`LM Studio connected! (${status.models.length} models detected)`, 'success');
      } else {
        showToast('Could not reach LM Studio on ' + status.baseUrl, 'error');
      }
      btn.disabled = false;
      btn.textContent = '🔌 Test LM Studio';
    });

    document.getElementById('btn-save-settings').addEventListener('click', async () => {
      const updated = {
        lmStudioUrl: document.getElementById('settings-lmstudio-url').value.trim(),
        selectedModel: document.getElementById('settings-lmstudio-model').value,
        aiProvider: document.getElementById('settings-ai-provider').value || 'auto',
        aiKeys: {
          groq: document.getElementById('settings-groq-key').value.trim(),
          claude: document.getElementById('settings-claude-key').value.trim()
        },
        aiModels: {
          groq: document.getElementById('settings-groq-model').value.trim(),
          claude: document.getElementById('settings-claude-model').value.trim()
        },
        autopilotMinScore: parseInt(document.getElementById('settings-min-score').value, 10) || 70,
        autopilotMaxDaily: parseInt(document.getElementById('settings-max-daily').value, 10) || 25,
        autopilotContactFilter: document.getElementById('settings-autopilot-contact-filter').value || 'any',
        autopilotAutoEmail: document.getElementById('settings-autopilot-auto-email').checked,
        senderName: document.getElementById('settings-sender-name').value.trim(),
        senderEmail: document.getElementById('settings-from-email').value.trim(),
        smtp: {
          host: document.getElementById('settings-smtp-host').value.trim(),
          port: parseInt(document.getElementById('settings-smtp-port').value, 10) || 587,
          user: document.getElementById('settings-smtp-user').value.trim(),
          pass: document.getElementById('settings-smtp-pass').value.trim(),
          fromEmail: document.getElementById('settings-from-email').value.trim()
        }
      };

      const res = await api.saveSettings(updated);
      if (res.ok) {
        state.settings = res.settings;
        showToast('Settings & Account connections saved!', 'success');
        modalSettings.style.display = 'none';
        await checkLMStudioHealth();
      } else {
        showToast('Failed to save settings: ' + res.error, 'error');
      }
    });
  }

  // --- AUTOPILOT RUNNER & LIVE STATUS ---
  async function runAutopilotBatch() {
    const btn = document.getElementById('btn-run-autopilot-batch');
    if (btn) {
      btn.disabled = true;
      btn.textContent = '⏳ Processing Queue...';
    }
    showToast('⚡ Running AI Autopilot Queue...', 'info');

    try {
      const res = await api.runAutopilotBatch();
      if (res.ok) {
        const count = typeof res.processedCount === 'number' ? res.processedCount : 0;
        showToast(`✅ Autopilot processed & outreached ${count} qualified leads!`, 'success');
        await loadLeads();
      } else {
        showToast('Autopilot error: ' + (res.error || 'Failed to run batch'), 'error');
      }
    } catch (err) {
      showToast('Autopilot error: ' + err.message, 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = '⚡ Run Batch AI';
      }
    }
  }

  async function updateAutopilotLiveBanner() {
    try {
      const res = await api.getAutopilotStatus();
      const bar = document.getElementById('autopilot-activity-bar');
      if (!bar) return;

      if (res.ok && res.enabled) {
        bar.style.display = 'flex';
        document.getElementById('autopilot-banner-action').textContent = res.currentAction || 'Hunting fresh verified email leads...';
        document.getElementById('ap-stat-scraped').textContent = `Scraped: ${res.stats?.autoScrapedCount || 0}`;
        document.getElementById('ap-stat-audited').textContent = `Audited: ${res.stats?.autoAuditedCount || 0}`;
        document.getElementById('ap-stat-emailed').textContent = `Auto-Emailed: ${res.stats?.autoOutreachedCount || 0}`;

        // Reload leads to show real-time updates
        await loadLeads();
      } else {
        bar.style.display = 'none';
      }
    } catch (e) {}
  }

  // --- LM STUDIO & SETTINGS HELPERS ---
  async function checkLMStudioHealth() {
    try {
      const status = await api.getLMStudioModels();
      state.lmStudioStatus = status;

      if (status.connected) {
        lmStudioIndicator.className = 'lm-indicator online';
        const modelName = status.models[0]?.name || 'Local LLM';
        lmStatusText.textContent = `🟢 LM Studio Connected (${modelName})`;
      } else {
        lmStudioIndicator.className = 'lm-indicator offline';
        lmStatusText.textContent = '🔴 LM Studio Offline (Start Local Server)';
      }
      return status;
    } catch (err) {
      lmStudioIndicator.className = 'lm-indicator offline';
      lmStatusText.textContent = '🔴 LM Studio Offline';
      return { connected: false, baseUrl: 'http://127.0.0.1:1234/v1' };
    }
  }

  async function loadSettings() {
    try {
      const res = await api.getSettings();
      if (res.ok) {
        state.settings = res.settings;
        toggleAutopilot.checked = !!res.settings.autopilotEnabled;
      }
    } catch (err) {}
  }

  async function populateSettingsModal() {
    const s = state.settings;
    document.getElementById('settings-ai-provider').value = s.aiProvider || 'auto';
    const groqKey = document.getElementById('settings-groq-key');
    const claudeKey = document.getElementById('settings-claude-key');
    groqKey.value = ''; claudeKey.value = '';
    groqKey.placeholder = s.aiKeys?.groqSource === 'env' ? 'managed by .env (GROQ_API_KEY)' : (s.aiKeys?.groqSource ? 'saved — leave blank to keep' : 'gsk_…');
    claudeKey.placeholder = s.aiKeys?.claudeSource === 'env' ? 'managed by .env (ANTHROPIC_API_KEY)' : (s.aiKeys?.claudeSource ? 'saved — leave blank to keep' : 'sk-ant-…');
    document.getElementById('settings-groq-model').value = (s.aiModels && s.aiModels.groq) || '';
    document.getElementById('settings-claude-model').value = (s.aiModels && s.aiModels.claude) || '';
    document.getElementById('settings-lmstudio-url').value = s.lmStudioUrl || 'http://127.0.0.1:1234/v1';
    document.getElementById('settings-min-score').value = s.autopilotMinScore || 70;
    document.getElementById('settings-max-daily').value = s.autopilotMaxDaily || 25;
    document.getElementById('settings-autopilot-contact-filter').value = s.autopilotContactFilter || 'any';
    document.getElementById('settings-autopilot-auto-email').checked = s.autopilotAutoEmail !== false;
    document.getElementById('settings-sender-name').value = s.senderName || 'Evan';
    document.getElementById('settings-from-email').value = s.senderEmail || s.smtp?.fromEmail || '';

    const smtp = s.smtp || {};
    document.getElementById('settings-smtp-host').value = smtp.host || '';
    document.getElementById('settings-smtp-port').value = smtp.port || 587;
    document.getElementById('settings-smtp-user').value = smtp.user || '';
    const passInput = document.getElementById('settings-smtp-pass');
    passInput.value = '';
    passInput.placeholder = smtp.passSource === 'env' ? 'managed by .env (SMTP_PASS)' : (smtp.passSource ? 'saved — leave blank to keep' : '16-char Gmail app password');

    // LM Studio model options (from the multi-provider status payload)
    const modelSelect = document.getElementById('settings-lmstudio-model');
    modelSelect.innerHTML = '<option value="">Auto-Detect Loaded Model (Default)</option>';
    const local = (state.lmStudioStatus && Array.isArray(state.lmStudioStatus.providers))
      ? state.lmStudioStatus.providers.find(p => p.id === 'lmstudio') : null;
    if (local && Array.isArray(local.models)) {
      local.models.forEach(id => {
        const opt = document.createElement('option');
        opt.value = id;
        opt.textContent = id;
        if (s.selectedModel === id) opt.selected = true;
        modelSelect.appendChild(opt);
      });
    }
  }

  // --- UTILS ---
  function showToast(message, type = 'info') {
    const container = document.getElementById('toast-container');
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.innerHTML = `<span>${message}</span>`;
    container.appendChild(toast);
    setTimeout(() => {
      toast.style.opacity = '0';
      setTimeout(() => toast.remove(), 300);
    }, 4000);
  }

  function getStatusClass(status) {
    switch (status) {
      case 'Review Needed':
      case 'Discovered': return 'status-review';
      case 'Outreach Sent': return 'status-sent';
      case 'Replied / Warm':
      case 'Meeting Booked': return 'status-warm';
      case 'Won / Closed': return 'status-won';
      case 'Not Interested / Lost':
      case 'Archived': return 'status-archived';
      default: return '';
    }
  }

  function formatDomain(url) {
    try {
      return new URL(url).hostname.replace(/^www\./, '');
    } catch (e) {
      return url;
    }
  }

  function formatDate(isoString) {
    if (!isoString) return '';
    const d = new Date(isoString);
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  }

  function escapeHtml(str) {
    if (!str) return '';
    return String(str).replace(/[&<>"']/g, m => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[m]));
  }

  function debounce(fn, wait) {
    let timeout;
    return (...args) => {
      clearTimeout(timeout);
      timeout = setTimeout(() => fn.apply(this, args), wait);
    };
  }

  // Boot
  init();
});
