// Frontend API Client for SHIFT AI Lead Generator

const API_BASE = '/api';

const api = {
  async getStatus() {
    const res = await fetch(`${API_BASE}/status`);
    return res.json();
  },

  async getLeads(params = {}) {
    const query = new URLSearchParams(params).toString();
    const res = await fetch(`${API_BASE}/leads?${query}`);
    return res.json();
  },

  async getLead(id) {
    const res = await fetch(`${API_BASE}/leads/${id}`);
    return res.json();
  },

  async createLead(leadData) {
    const res = await fetch(`${API_BASE}/leads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(leadData)
    });
    return res.json();
  },

  async updateLead(id, updates) {
    const res = await fetch(`${API_BASE}/leads/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updates)
    });
    return res.json();
  },

  async deleteLead(id) {
    const res = await fetch(`${API_BASE}/leads/${id}`, {
      method: 'DELETE'
    });
    return res.json();
  },

  async clearAllLeads() {
    const res = await fetch(`${API_BASE}/leads/clear-all`, {
      method: 'POST'
    });
    return res.json();
  },

  async auditAndScore(id) {
    const res = await fetch(`${API_BASE}/leads/${id}/audit-and-score`, {
      method: 'POST'
    });
    return res.json();
  },

  async sendOutreach(id, data) {
    const res = await fetch(`${API_BASE}/leads/${id}/outreach`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
    return res.json();
  },

  async discoverUrl(data) {
    const res = await fetch(`${API_BASE}/discover/url`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
    return res.json();
  },

  async discoverNiche(data) {
    const res = await fetch(`${API_BASE}/discover/niche`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
    return res.json();
  },

  async importCsv(csvContent) {
    const res = await fetch(`${API_BASE}/discover/csv`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ csvContent })
    });
    return res.json();
  },

  async runAutopilotBatch() {
    const res = await fetch(`${API_BASE}/autopilot/run`, {
      method: 'POST'
    });
    return res.json();
  },

  async getAutopilotStatus() {
    const res = await fetch(`${API_BASE}/autopilot/status`);
    return res.json();
  },

  async getSettings() {
    const res = await fetch(`${API_BASE}/settings`);
    return res.json();
  },

  async saveSettings(settings) {
    const res = await fetch(`${API_BASE}/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings)
    });
    return res.json();
  },

  async testEmail(toEmail, smtp) {
    const res = await fetch(`${API_BASE}/settings/test-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ toEmail, smtp })
    });
    return res.json();
  },

  async restoreJson(backupData, mode = 'merge') {
    const res = await fetch(`${API_BASE}/backup/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ backupData, mode })
    });
    return res.json();
  },

  async getLMStudioModels() {
    const res = await fetch(`${API_BASE}/lmstudio/models`);
    return res.json();
  }
};
