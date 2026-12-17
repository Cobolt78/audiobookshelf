<template>
  <div class="w-full">
    <app-settings-content header-text="Security & Brute-Force Protection">
      <!-- Connection Diagnostic Banner -->
      <div class="bg-primary/20 border border-white/10 rounded-lg p-3 mb-6 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div class="flex items-start md:items-center gap-3">
          <span class="material-symbols text-2xl" :class="detectedClientIp.spoofAttempt ? 'text-error' : detectedClientIp.viaCloudflare ? 'text-emerald-400' : 'text-sky-400'">
            {{ detectedClientIp.spoofAttempt ? 'gpp_bad' : 'verified_user' }}
          </span>
          <div class="text-xs space-y-0.5">
            <p class="font-semibold text-white flex flex-wrap items-center gap-2">
              <span>Your Detected Client IP:</span>
              <span class="font-mono bg-black/40 px-2 py-0.5 rounded border border-white/10 text-emerald-300">{{ detectedClientIp.ip || 'Unknown' }}</span>
              <span v-if="detectedClientIp.country" class="px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-300 border border-sky-500/30 font-mono">{{ detectedClientIp.country }}</span>
              <span v-if="detectedClientIp.viaCloudflare" class="px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">Via Synology → Cloudflare</span>
              <span v-else-if="detectedClientIp.viaTrustedProxy" class="px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30">Via Trusted Proxy (Direct/LAN)</span>
              <span v-else class="px-2 py-0.5 rounded bg-white/10 text-gray-300">Direct Socket</span>
            </p>
            <p class="text-gray-400">
              Socket Peer: <span class="font-mono text-gray-300">{{ detectedClientIp.rawSocketIp || 'n/a' }}</span>
              <span v-if="detectedClientIp.proxyPeerIp"> · Proxy Peer: <span class="font-mono text-gray-300">{{ detectedClientIp.proxyPeerIp }}</span></span>
              <span v-if="detectedClientIp.cfRay"> · CF-Ray: <span class="font-mono text-gray-300">{{ detectedClientIp.cfRay }}</span></span>
            </p>
          </div>
        </div>
        <div class="flex items-center gap-2">
          <ui-btn color="bg-primary" small :loading="loading" @click="loadOverview">
            <span class="material-symbols text-sm mr-1">refresh</span>
            Refresh
          </ui-btn>
        </div>
      </div>

      <!-- KPI Summary Cards -->
      <div class="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-6">
        <div class="bg-primary/20 border border-white/5 rounded-lg p-3">
          <p class="text-xs uppercase font-semibold text-gray-400 mb-1">Active Silent Bans</p>
          <p class="text-2xl font-bold font-mono" :class="kpis.activeBansCount > 0 ? 'text-rose-400' : 'text-emerald-400'">{{ kpis.activeBansCount }}</p>
          <p class="text-[11px] text-gray-400 mt-1">Currently returning silent 401</p>
        </div>

        <div class="bg-primary/20 border border-white/5 rounded-lg p-3">
          <p class="text-xs uppercase font-semibold text-gray-400 mb-1">Failed Logins (24h)</p>
          <p class="text-2xl font-bold font-mono text-amber-400">{{ kpis.failedLogins24h }}</p>
          <p class="text-[11px] text-gray-400 mt-1">Across all endpoints</p>
        </div>

        <div class="bg-primary/20 border border-white/5 rounded-lg p-3">
          <p class="text-xs uppercase font-semibold text-gray-400 mb-1">Silent Blocks (24h)</p>
          <p class="text-2xl font-bold font-mono text-purple-400">{{ kpis.blockedRequests24h }}</p>
          <p class="text-[11px] text-gray-400 mt-1">Requests dropped pre-auth</p>
        </div>

        <div class="bg-primary/20 border border-white/5 rounded-lg p-3">
          <p class="text-xs uppercase font-semibold text-gray-400 mb-1">Attacking IPs (24h)</p>
          <p class="text-2xl font-bold font-mono text-sky-400">{{ kpis.uniqueAttackingIps24h }}</p>
          <p class="text-[11px] text-gray-400 mt-1">Unique real client IPs</p>
        </div>
      </div>

      <!-- Active Bans & Manual Ban Form -->
      <div class="bg-black/20 border border-white/10 rounded-lg p-4 mb-6">
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-4">
          <h2 class="text-lg font-semibold flex items-center">
            <span class="material-symbols mr-2 text-rose-400">block</span>
            Active IP Bans
            <span class="ml-2 text-xs font-mono text-gray-400">({{ activeBans.length }})</span>
          </h2>
          <ui-btn color="bg-primary/60 hover:bg-primary" small @click="showManualBanForm = !showManualBanForm">
            <span class="material-symbols text-sm mr-1">{{ showManualBanForm ? 'close' : 'add' }}</span>
            {{ showManualBanForm ? 'Cancel' : 'Manual Ban IP' }}
          </ui-btn>
        </div>

        <!-- Inline Manual Ban Form -->
        <div v-if="showManualBanForm" class="bg-black/30 border border-white/10 rounded-lg p-3 mb-4 grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
          <ui-text-input-with-label v-model.trim="manualBan.ip" label="IP Address" placeholder="e.g. 203.0.113.50" />
          <ui-text-input-with-label v-model.number="manualBan.durationMinutes" type="number" min="1" label="Duration (Minutes)" />
          <ui-text-input-with-label v-model.trim="manualBan.reason" label="Reason" placeholder="Manual admin ban" />
          <div>
            <ui-btn color="bg-error" small :loading="banningIp" class="w-full" @click="submitManualBan">
              Ban IP Now
            </ui-btn>
          </div>
        </div>

        <div v-if="!activeBans.length" class="text-sm text-gray-400 py-4 text-center bg-black/20 rounded border border-white/5">
          No IPs are currently banned.
        </div>

        <div v-else class="overflow-x-auto">
          <table class="w-full text-left text-xs border-collapse">
            <thead>
              <tr class="border-b border-white/10 text-gray-400 uppercase text-[11px]">
                <th class="py-2 pr-3">Real IP</th>
                <th class="py-2 pr-3">Reason</th>
                <th class="py-2 pr-3">Usernames Tried</th>
                <th class="py-2 pr-3">Fails / Blocked</th>
                <th class="py-2 pr-3">Expires In</th>
                <th class="py-2 text-right">Action</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="ban in activeBans" :key="ban.ip" class="border-b border-white/5 hover:bg-white/5">
                <td class="py-2.5 pr-3 font-mono text-rose-300 whitespace-nowrap">
                  {{ ban.ip }}
                  <span v-if="ban.country" class="ml-1 px-1.5 py-0.5 text-[10px] rounded bg-white/10 text-gray-200">{{ ban.country }}</span>
                  <span v-if="ban.isManual" class="ml-1 px-1.5 py-0.5 text-[10px] rounded bg-amber-500/20 text-amber-300">Manual</span>
                </td>
                <td class="py-2.5 pr-3 text-gray-200">{{ ban.reason }}</td>
                <td class="py-2.5 pr-3 font-mono text-gray-300 max-w-[220px] truncate" :title="(ban.usernamesTried || []).join(', ')">
                  {{ (ban.usernamesTried || []).join(', ') || '—' }}
                </td>
                <td class="py-2.5 pr-3 font-mono">
                  <span class="text-amber-300">{{ ban.failedAttempts }}</span> / <span class="text-purple-300">{{ ban.blockedCount }}</span>
                </td>
                <td class="py-2.5 pr-3 font-mono text-emerald-300 whitespace-nowrap">{{ formatRemaining(ban.remainingMs) }}</td>
                <td class="py-2.5 text-right whitespace-nowrap">
                  <ui-btn color="bg-success" small :loading="unbanningIp === ban.ip" @click="unbanIp(ban.ip)">
                    Unban
                  </ui-btn>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- Configuration Grid: Brute-Force & Gotify -->
      <div class="grid grid-cols-1 xl:grid-cols-2 gap-6 mb-6">
        <!-- Brute-Force & Proxy Settings -->
        <div class="bg-black/20 border border-white/10 rounded-lg p-4 space-y-4">
          <h2 class="text-lg font-semibold flex items-center border-b border-white/10 pb-2">
            <span class="material-symbols mr-2 text-sky-400">shield</span>
            Brute-Force &amp; Proxy Settings
          </h2>

          <div class="flex items-center justify-between py-1">
            <div>
              <p class="text-sm font-semibold">Enable Brute-Force Protection</p>
              <p class="text-xs text-gray-400">Track failed logins by real client IP &amp; silently ban repeat offenders</p>
            </div>
            <ui-toggle-switch v-model="form.securityEnabled" label="Enable Brute-Force Protection" />
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <ui-text-input-with-label v-model.number="form.securityMaxFailedAttempts" type="number" min="1" label="Max Failures" note="(default 6)" />
            <ui-text-input-with-label v-model.number="form.securityWindowMinutes" type="number" min="1" label="Window (Mins)" note="(default 15)" />
            <ui-text-input-with-label v-model.number="form.securityBanDurationMinutes" type="number" min="1" label="Ban Duration (Mins)" note="(default 60)" />
          </div>

          <div class="flex items-center justify-between py-1">
            <div>
              <p class="text-sm font-semibold">Verify Cloudflare Edge Peer IPs</p>
              <p class="text-xs text-gray-400">Only trust CF-Connecting-IP when Synology's peer IP is inside Cloudflare CIDRs</p>
            </div>
            <ui-toggle-switch v-model="form.securityVerifyCloudflareIp" label="Verify Cloudflare Edge Peer IPs" />
          </div>

          <ui-text-input-with-label
            v-model="form.securityTrustedProxies"
            label="Trusted Reverse Proxy IPs / CIDRs"
            placeholder="127.0.0.1, ::1, 192.168.61.249"
          />

          <div>
            <ui-text-input-with-label
              v-model="form.securityAllowlistIps"
              label="Ban-Exempt Allowlist IPs / CIDRs"
              placeholder="192.168.61.0/24, 127.0.0.1, ::1, 100.105.0.0/16"
            />
            <p class="text-[11px] text-gray-400 mt-1 px-1">Allowlisted IPs are never banned (still logged and can trigger alerts).</p>
          </div>

          <div class="w-48">
            <ui-text-input-with-label v-model.number="form.securityEventRetentionDays" type="number" min="1" label="Log Retention (Days)" />
          </div>

          <div class="flex justify-end pt-2 border-t border-white/10">
            <ui-btn color="bg-success" small :loading="savingSettings" @click="saveSettings">
              Save Security Settings
            </ui-btn>
          </div>
        </div>

        <!-- Gotify Alerting Settings -->
        <div class="bg-black/20 border border-white/10 rounded-lg p-4 space-y-4">
          <h2 class="text-lg font-semibold flex items-center border-b border-white/10 pb-2">
            <span class="material-symbols mr-2 text-amber-400">notifications_active</span>
            Gotify Security Alerts
          </h2>

          <ui-text-input-with-label
            v-model="form.securityGotifyUrl"
            label="Gotify Server URL"
            placeholder="http://192.168.61.225:8888"
          />

          <div>
            <ui-text-input-with-label
              v-model="gotifyTokenInput"
              type="password"
              autocomplete="new-password"
              label="Gotify App Token"
              :placeholder="hasGotifyToken ? 'Token saved (leave blank to keep existing)' : 'Enter Gotify application token'"
            />
            <div class="flex items-center justify-between mt-1 px-1">
              <p class="text-[11px]" :class="hasGotifyToken ? 'text-emerald-400' : 'text-amber-300'">
                {{ hasGotifyToken ? 'App token is securely stored on the server (masked).' : 'No Gotify token saved yet.' }}
              </p>
              <button v-if="hasGotifyToken" type="button" class="text-[11px] text-rose-400 hover:underline" @click="clearGotifyToken">
                Clear Saved Token
              </button>
            </div>
          </div>

          <div class="space-y-2.5 pt-1">
            <div class="flex items-center justify-between">
              <span class="text-sm">Alert on IP Ban (6 failures / 15m)</span>
              <ui-toggle-switch v-model="form.securityNotifyOnBan" label="Alert on IP Ban" />
            </div>
            <div class="flex items-center justify-between">
              <div class="flex items-center gap-2">
                <span class="text-sm">Early Warning Alert at</span>
                <input
                  v-model.number="form.securityWarningThreshold"
                  type="number"
                  min="1"
                  max="50"
                  class="w-14 px-2 py-0.5 text-xs bg-primary border border-gray-600 rounded text-white text-center"
                />
                <span class="text-sm">failures</span>
              </div>
              <ui-toggle-switch v-model="form.securityNotifyOnWarning" label="Early Warning Alert" />
            </div>
            <div class="flex items-center justify-between">
              <span class="text-sm">Alert on Failed Login for root / Admin Accounts</span>
              <ui-toggle-switch v-model="form.securityNotifyOnAdminFailure" label="Alert on Admin Failure" />
            </div>
            <div class="flex items-center justify-between">
              <span class="text-sm">Alert on Direct-Origin Bypass / Spoofed CF Header</span>
              <ui-toggle-switch v-model="form.securityNotifyOnSpoofAttempt" label="Alert on Spoof Attempt" />
            </div>
            <div class="flex items-center justify-between">
              <span class="text-sm">Alert on Admin Login from Brand-New IP</span>
              <ui-toggle-switch v-model="form.securityNotifyOnAdminNewIp" label="Alert on Admin New IP" />
            </div>
          </div>

          <div class="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/10">
            <ui-btn color="bg-primary" small :loading="testingGotify" @click="sendTestGotify">
              <span class="material-symbols text-sm mr-1">send</span>
              Send Test Alert
            </ui-btn>
            <ui-btn color="bg-success" small :loading="savingSettings" @click="saveSettings">
              Save Alert Settings
            </ui-btn>
          </div>
        </div>
      </div>

      <!-- Recent Security Events Table -->
      <div class="bg-black/20 border border-white/10 rounded-lg p-4">
        <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-3 mb-4">
          <h2 class="text-lg font-semibold flex items-center">
            <span class="material-symbols mr-2 text-emerald-400">history</span>
            Recent Security Events
          </h2>

          <div class="flex flex-wrap items-center gap-2">
            <div class="inline-flex flex-wrap rounded-md bg-black/40 p-1 border border-white/10">
              <button
                v-for="f in eventFilterOptions"
                :key="f.value"
                type="button"
                class="px-2.5 py-1 text-xs font-medium rounded transition-colors"
                :class="selectedEventType === f.value ? 'bg-primary text-white' : 'text-gray-400 hover:text-white'"
                @click="selectEventFilter(f.value)"
              >
                {{ f.label }}
              </button>
            </div>

            <input
              v-model.trim="filterIp"
              type="text"
              placeholder="Filter IP..."
              class="w-36 px-2.5 py-1 text-xs bg-primary/40 border border-white/10 rounded text-white placeholder-gray-400"
              @keyup.enter="loadOverview"
            />

            <ui-btn color="bg-error" small :loading="clearingEvents" @click="clearEvents">
              Clear Log
            </ui-btn>
          </div>
        </div>

        <div v-if="loading" class="py-10 flex justify-center">
          <ui-loading-indicator />
        </div>

        <div v-else-if="!recentEvents.length" class="text-sm text-gray-400 py-8 text-center bg-black/20 rounded border border-white/5">
          No security events recorded for the selected filter.
        </div>

        <div v-else class="overflow-x-auto">
          <table class="w-full text-left text-xs border-collapse">
            <thead>
              <tr class="border-b border-white/10 text-gray-400 uppercase text-[11px]">
                <th class="py-2 pr-3">Time</th>
                <th class="py-2 pr-3">Event</th>
                <th class="py-2 pr-3">Real IP</th>
                <th class="py-2 pr-3">Username</th>
                <th class="py-2 pr-3">Details</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="ev in recentEvents" :key="ev.id" class="border-b border-white/5 hover:bg-white/5">
                <td class="py-2 pr-3 font-mono text-gray-400 whitespace-nowrap">{{ formatTimestamp(ev.eventTime) }}</td>
                <td class="py-2 pr-3 whitespace-nowrap">
                  <span class="px-2 py-0.5 rounded text-[11px] font-semibold" :class="eventBadgeClass(ev.eventType)">
                    {{ formatEventLabel(ev.eventType) }}
                  </span>
                </td>
                <td class="py-2 pr-3 font-mono text-gray-200 whitespace-nowrap">
                  {{ ev.ip }}
                  <span v-if="ev.country" class="ml-1 px-1 py-0.5 text-[10px] rounded bg-white/10 text-gray-300">{{ ev.country }}</span>
                </td>
                <td class="py-2 pr-3 font-mono text-gray-300">{{ ev.username || '—' }}</td>
                <td class="py-2 pr-3 text-gray-300 max-w-md truncate" :title="formatEventDetails(ev)">
                  {{ formatEventDetails(ev) }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </app-settings-content>
  </div>
</template>

<script>
export default {
  data() {
    return {
      loading: false,
      savingSettings: false,
      testingGotify: false,
      banningIp: false,
      unbanningIp: null,
      clearingEvents: false,
      showManualBanForm: false,
      detectedClientIp: {},
      kpis: {
        activeBansCount: 0,
        failedLogins24h: 0,
        blockedRequests24h: 0,
        uniqueAttackingIps24h: 0
      },
      activeBans: [],
      recentEvents: [],
      hasGotifyToken: false,
      gotifyTokenInput: '',
      form: {
        securityEnabled: true,
        securityMaxFailedAttempts: 6,
        securityWindowMinutes: 15,
        securityBanDurationMinutes: 60,
        securityVerifyCloudflareIp: true,
        securityTrustedProxies: '127.0.0.1, ::1, 192.168.61.249',
        securityAllowlistIps: '192.168.61.0/24, 127.0.0.1, ::1, 100.105.0.0/16',
        securityEventRetentionDays: 30,
        securityGotifyUrl: 'http://192.168.61.225:8888',
        securityNotifyOnBan: true,
        securityNotifyOnWarning: true,
        securityWarningThreshold: 3,
        securityNotifyOnAdminFailure: true,
        securityNotifyOnAdminNewIp: true,
        securityNotifyOnSpoofAttempt: true
      },
      manualBan: {
        ip: '',
        durationMinutes: 60,
        reason: 'Manual admin ban'
      },
      selectedEventType: '',
      filterIp: '',
      eventFilterOptions: [
        { label: 'All', value: '' },
        { label: 'Bans', value: 'ip_banned' },
        { label: 'Failed Logins', value: 'failed_login' },
        { label: 'Silent Blocks', value: 'banned_request_blocked' },
        { label: 'Spoof Attempts', value: 'spoof_attempt' },
        { label: 'Admin New IP', value: 'admin_new_ip_login' }
      ]
    }
  },
  methods: {
    async loadOverview() {
      this.loading = true
      try {
        const params = new URLSearchParams()
        if (this.selectedEventType) params.set('eventType', this.selectedEventType)
        if (this.filterIp) params.set('ip', this.filterIp)
        const query = params.toString()
        const data = await this.$axios.$get(`/api/security/overview${query ? `?${query}` : ''}`)
        this.kpis = data.kpis || this.kpis
        this.activeBans = data.activeBans || []
        this.recentEvents = data.recentEvents || []
        this.detectedClientIp = data.detectedClientIp || {}
        if (data.settings) {
          this.hasGotifyToken = Boolean(data.settings.hasGotifyToken)
          Object.keys(this.form).forEach((key) => {
            if (data.settings[key] !== undefined) {
              this.form[key] = data.settings[key]
            }
          })
        }
      } catch (err) {
        console.error('Failed to load security overview', err)
        this.$toast.error(err.response?.data?.error || 'Failed to load security overview')
      } finally {
        this.loading = false
      }
    },
    async saveSettings() {
      this.savingSettings = true
      try {
        const payload = { ...this.form }
        if (this.gotifyTokenInput && this.gotifyTokenInput.trim()) {
          payload.securityGotifyToken = this.gotifyTokenInput.trim()
        }
        const res = await this.$axios.$patch('/api/security/settings', payload)
        if (res.settings) {
          this.hasGotifyToken = Boolean(res.settings.hasGotifyToken)
        }
        this.gotifyTokenInput = ''
        this.$toast.success('Security settings saved')
      } catch (err) {
        console.error('Failed saving security settings', err)
        this.$toast.error(err.response?.data?.error || 'Failed to save security settings')
      } finally {
        this.savingSettings = false
      }
    },
    async clearGotifyToken() {
      this.savingSettings = true
      try {
        const res = await this.$axios.$patch('/api/security/settings', { clearGotifyToken: true })
        this.hasGotifyToken = Boolean(res.settings?.hasGotifyToken)
        this.gotifyTokenInput = ''
        this.$toast.success('Gotify token cleared')
      } catch (err) {
        this.$toast.error(err.response?.data?.error || 'Failed to clear token')
      } finally {
        this.savingSettings = false
      }
    },
    async sendTestGotify() {
      this.testingGotify = true
      try {
        const res = await this.$axios.$post('/api/security/gotify/test')
        this.$toast.success(`Test Gotify alert delivered (${res.latencyMs}ms)`)
      } catch (err) {
        this.$toast.error(err.response?.data?.error || 'Gotify test alert failed')
      } finally {
        this.testingGotify = false
      }
    },
    async submitManualBan() {
      if (!this.manualBan.ip) {
        this.$toast.error('Enter an IP address to ban')
        return
      }
      this.banningIp = true
      try {
        await this.$axios.$post('/api/security/bans', this.manualBan)
        this.$toast.success(`Banned ${this.manualBan.ip}`)
        this.manualBan.ip = ''
        this.showManualBanForm = false
        await this.loadOverview()
      } catch (err) {
        this.$toast.error(err.response?.data?.error || 'Failed to ban IP')
      } finally {
        this.banningIp = false
      }
    },
    async unbanIp(ip) {
      this.unbanningIp = ip
      try {
        await this.$axios.$delete(`/api/security/bans/${encodeURIComponent(ip)}`)
        this.$toast.success(`Unbanned ${ip}`)
        await this.loadOverview()
      } catch (err) {
        this.$toast.error(err.response?.data?.error || 'Failed to unban IP')
      } finally {
        this.unbanningIp = null
      }
    },
    async clearEvents() {
      this.clearingEvents = true
      try {
        await this.$axios.$delete('/api/security/events')
        this.$toast.success('Security event log cleared')
        await this.loadOverview()
      } catch (err) {
        this.$toast.error(err.response?.data?.error || 'Failed to clear events')
      } finally {
        this.clearingEvents = false
      }
    },
    selectEventFilter(val) {
      this.selectedEventType = val
      this.loadOverview()
    },
    formatRemaining(ms) {
      if (!ms || ms <= 0) return 'Expired'
      const totalSec = Math.ceil(ms / 1000)
      const hrs = Math.floor(totalSec / 3600)
      const mins = Math.floor((totalSec % 3600) / 60)
      const secs = totalSec % 60
      if (hrs > 0) return `${hrs}h ${mins}m`
      if (mins > 0) return `${mins}m ${secs}s`
      return `${secs}s`
    },
    formatTimestamp(ts) {
      if (!ts) return '—'
      return new Date(ts).toLocaleString()
    },
    formatEventLabel(type) {
      const map = {
        failed_login: 'Failed Login',
        ip_banned: 'IP Banned',
        banned_request_blocked: 'Silent Block',
        ip_unbanned: 'Unbanned',
        spoof_attempt: 'Spoof / Bypass',
        admin_new_ip_login: 'Admin New IP',
        manual_ban: 'Manual Ban',
        failed_refresh: 'Failed Refresh',
        failed_socket_auth: 'Socket Auth'
      }
      return map[type] || type
    },
    eventBadgeClass(type) {
      const map = {
        failed_login: 'bg-amber-500/20 text-amber-300 border border-amber-500/30',
        ip_banned: 'bg-rose-500/20 text-rose-300 border border-rose-500/30',
        manual_ban: 'bg-rose-500/20 text-rose-300 border border-rose-500/30',
        banned_request_blocked: 'bg-purple-500/20 text-purple-300 border border-purple-500/30',
        ip_unbanned: 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30',
        spoof_attempt: 'bg-red-600/30 text-red-200 border border-red-500/50',
        admin_new_ip_login: 'bg-sky-500/20 text-sky-300 border border-sky-500/30'
      }
      return map[type] || 'bg-white/10 text-gray-300'
    },
    formatEventDetails(ev) {
      const d = ev.details || {}
      if (ev.eventType === 'failed_login') {
        return `${d.reason || 'Failed'} (attempt #${d.failuresInWindow || 1}${d.allowlisted ? ', allowlisted' : ''})`
      }
      if (ev.eventType === 'ip_banned') {
        return `${d.failedAttempts || 6} failures in ${d.windowMinutes || 15}m → ${d.banDurationMinutes || 60}m ban`
      }
      if (ev.eventType === 'banned_request_blocked') {
        return `${ev.path || '/'} (total blocked: ${d.blockedCount || 1})`
      }
      if (ev.eventType === 'spoof_attempt') {
        return `Forged CF-Connecting-IP: ${d.forgedCfConnectingIp || '?'} on ${ev.path || '/'}`
      }
      if (ev.eventType === 'admin_new_ip_login') {
        return `${d.userType || 'admin'} (${d.viaCloudflare ? 'Cloudflare' : 'Direct/LAN'})`
      }
      if (ev.eventType === 'manual_ban') {
        return `${d.reason || 'Manual ban'} (${d.durationMinutes || 60}m)`
      }
      if (ev.eventType === 'ip_unbanned') {
        return `Unbanned by ${d.unbannedBy || 'admin'}`
      }
      return ev.path || '—'
    }
  },
  mounted() {
    this.loadOverview()
  }
}
</script>
