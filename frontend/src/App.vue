<script setup>
import { ref, onMounted, onUnmounted, computed, watch, nextTick } from 'vue';
import api from './services/api';
import {
  LayoutDashboard, Users, Server, LineChart, Bell, Send, FileText, Settings,
  Play, Square, AlertTriangle, MapPin, RefreshCw, Plus, Trash2, User, Cpu, HardDrive, MemoryStick,
} from 'lucide-vue-next';
import { Line, Doughnut } from 'vue-chartjs';
import {
  Chart as ChartJS, CategoryScale, LinearScale, PointElement, LineElement, Tooltip, Filler, Legend, ArcElement,
} from 'chart.js';

ChartJS.register(CategoryScale, LinearScale, PointElement, LineElement, Tooltip, Filler, Legend, ArcElement);

const page = ref('Dashboard');
const loading = ref(false);
const dashboard = ref({});
const accounts = ref([]);
const instances = ref([]);
const alerts = ref([]);
const telegram = ref({ configured: false, chatId: '', botToken: '' });
const telegramForm = ref({ botToken: '', chatId: '' });
const search = ref('');
const showAdd = ref(false);
const error = ref('');
const selected = ref(null);
const selectedMetrics = ref([]);
const chartInstanceId = ref('');
const range = ref('24H');
const autoRefresh = ref(true);
const emptyForm = () => ({ name: '', accountId: '', authType: 'accessKey', roleArn: '', externalId: '', accessKeyId: '', secretAccessKey: '', regions: 'ap-east-1' });
const form = ref(emptyForm());
let timer;

const nav = [
  { name: 'Dashboard', icon: LayoutDashboard },
  { name: 'Accounts', icon: Users },
  { name: 'EC2 Instances', icon: Server },
  { name: 'Metrics & Charts', icon: LineChart },
  { name: 'Alerts', icon: Bell },
  { name: 'Telegram Bot', icon: Send },
  { name: 'Reports', icon: FileText },
  { name: 'Settings', icon: Settings },
];
const ranges = ['1H', '6H', '24H', '7D', '30D'];
const titles = {
  Dashboard: ['Dashboard', 'Tổng quan hạ tầng AWS – Giám sát nhiều tài khoản và EC2 theo thời gian thực'],
  Accounts: ['Accounts', 'Kết nối tài khoản AWS bằng Access Key hoặc IAM Role chỉ đọc'],
  'EC2 Instances': ['EC2 Instances', 'Danh sách máy chủ EC2 đã đồng bộ từ các tài khoản'],
  'Metrics & Charts': ['Metrics & Charts', 'CPU và Network In/Out theo khoảng thời gian đã chọn'],
  Alerts: ['Alerts', 'Lịch sử cảnh báo CPU, traffic và trạng thái instance'],
  'Telegram Bot': ['Telegram Bot', 'Kênh gửi cảnh báo khi vượt ngưỡng và khi phục hồi'],
  Reports: ['Reports', 'Xuất dữ liệu instance và cảnh báo đang lưu trong hệ thống'],
  Settings: ['Settings', 'Ngưỡng giám sát và mô hình quyền chỉ đọc'],
};

const filteredInstances = computed(() =>
  instances.value.filter((x) =>
    `${x.awsInstanceId} ${x.name || ''} ${x.account?.name || ''}`.toLowerCase().includes(search.value.toLowerCase()),
  ),
);
const runningPct = computed(() => {
  const total = dashboard.value.instances || 0;
  return total ? ((dashboard.value.running || 0) / total) * 100 : 0;
});
const chartInstance = computed(() => instances.value.find((x) => x.id === chartInstanceId.value) || instances.value[0] || null);
const chartInstanceLabel = computed(() => chartInstance.value ? `${chartInstance.value.account?.name || ''} · ${chartInstance.value.name || chartInstance.value.awsInstanceId}` : 'Chưa có instance');
const chartCpu = computed(() => chartInstance.value?.metrics?.[0]?.cpu ?? null);
const chartRows = computed(() => aggregate((dashboard.value.latestMetrics || []).filter((row) => row.instanceId === chartInstance.value?.id)));
const cpuChart = computed(() => ({
  labels: chartRows.value.map((x) => x.label),
  datasets: [{
    label: 'CPU %',
    data: chartRows.value.map((x) => x.cpu),
    borderColor: '#2f80ed',
    backgroundColor: 'rgba(47,128,237,.16)',
    fill: true,
    tension: 0.35,
    pointRadius: 2,
  }],
}));
const trafficChart = computed(() => ({
  labels: chartRows.value.map((x) => x.label),
  datasets: [
    { label: 'Download (In)', data: chartRows.value.map((x) => x.networkInMbps), borderColor: '#2f80ed', backgroundColor: 'rgba(47,128,237,.12)', fill: true, tension: 0.35, pointRadius: 0 },
    { label: 'Upload (Out)', data: chartRows.value.map((x) => x.networkOutMbps), borderColor: '#22c55e', backgroundColor: 'rgba(34,197,94,.10)', fill: true, tension: 0.35, pointRadius: 0 },
  ],
}));
const doughnutData = computed(() => ({
  labels: ['Running', 'Stopped'],
  datasets: [{
    data: [dashboard.value.instanceSplit?.running || 0, dashboard.value.instanceSplit?.stopped || 0],
    backgroundColor: ['#22c55e', '#cbd5e1'],
    borderWidth: 0,
  }],
}));
const selectedChart = computed(() => {
  const rows = [...selectedMetrics.value].reverse();
  return {
    labels: rows.map((x) => new Date(x.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })),
    datasets: [
      { label: 'CPU %', data: rows.map((x) => x.cpu), borderColor: '#2f80ed', backgroundColor: 'rgba(47,128,237,.12)', fill: true, tension: 0.35, yAxisID: 'y' },
      { label: 'Network In Mbps', data: rows.map((x) => x.networkInMbps), borderColor: '#0ea5e9', tension: 0.35, yAxisID: 'y1' },
      { label: 'Network Out Mbps', data: rows.map((x) => x.networkOutMbps), borderColor: '#22c55e', tension: 0.35, yAxisID: 'y1' },
    ],
  };
});
const lineOptions = {
  responsive: true,
  maintainAspectRatio: false,
  plugins: { legend: { display: false } },
  scales: {
    y: { beginAtZero: true, grid: { color: '#edf1f6' }, ticks: { color: '#7b8aa0' } },
    x: { grid: { display: false }, ticks: { color: '#7b8aa0', maxTicksLimit: 8 } },
  },
};
const cpuPeak = computed(() => Math.max(0, ...chartRows.value.map((x) => Number(x.cpu) || 0)));
const cpuOptions = computed(() => ({
  ...lineOptions,
  scales: {
    ...lineOptions.scales,
    y: {
      ...lineOptions.scales.y,
      max: cpuPeak.value <= 1 ? 1 : cpuPeak.value <= 5 ? 5 : cpuPeak.value <= 20 ? 20 : 100,
      ticks: { callback: (v) => `${v}%`, color: '#7b8aa0' },
    },
  },
}));
const doughnutOptions = { responsive: true, maintainAspectRatio: false, cutout: '72%', plugins: { legend: { display: false } } };
const selectedChartOptions = {
  ...lineOptions,
  plugins: { legend: { position: 'bottom' } },
  scales: {
    y: { beginAtZero: true, position: 'left', title: { display: true, text: 'CPU %' }, grid: { color: '#edf1f6' } },
    y1: { beginAtZero: true, position: 'right', title: { display: true, text: 'Mbps' }, grid: { drawOnChartArea: false } },
    x: { grid: { display: false } },
  },
};

function aggregate(rows) {
  const buckets = new Map();
  for (const row of rows) {
    const key = new Date(row.timestamp);
    key.setSeconds(0, 0);
    const id = key.toISOString();
    const item = buckets.get(id) || { label: key.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), cpu: [], networkInMbps: [], networkOutMbps: [] };
    if (row.cpu != null) item.cpu.push(row.cpu);
    if (row.networkInMbps != null) item.networkInMbps.push(row.networkInMbps);
    if (row.networkOutMbps != null) item.networkOutMbps.push(row.networkOutMbps);
    buckets.set(id, item);
  }
  const avg = (values) => values.length ? values.reduce((s, v) => s + v, 0) / values.length : null;
  return [...buckets.values()].map((x) => ({
    label: x.label,
    cpu: avg(x.cpu),
    networkInMbps: avg(x.networkInMbps),
    networkOutMbps: avg(x.networkOutMbps),
  }));
}
function instanceLabel(instance) {
  return `${instance.account?.name || ''} · ${instance.name || instance.awsInstanceId}`;
}
function accountInstance(accountId) {
  return instances.value.find((x) => x.accountId === accountId || x.account?.id === accountId) || null;
}
function focusInstance(instance) {
  if (!instance?.id) return;
  chartInstanceId.value = instance.id;
  nextTick(() => document.querySelector('.charts')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
}
function fmt(value, digits = 1) {
  return value == null || Number.isNaN(Number(value)) ? '—' : Number(value).toFixed(digits);
}
function regionMark(region) {
  const map = { 'ap-east-1': 'HK', 'ap-southeast-1': 'SG', 'ap-northeast-1': 'JP', 'ap-southeast-2': 'AU', 'us-east-1': 'US', 'eu-west-1': 'EU' };
  return map[region] || region.slice(0, 2).toUpperCase();
}
function gaugeStyle(value, color) {
  const pct = Math.max(0, Math.min(100, value || 0));
  return { background: `conic-gradient(${color} ${pct * 1.8}deg, #e8eef6 0)` };
}
function downloadCsv(filename, rows) {
  if (!rows.length) return;
  const headers = Object.keys(rows[0]);
  const csv = [headers.join(','), ...rows.map((row) => headers.map((key) => `"${String(row[key] ?? '').replaceAll('"', '""')}"`).join(','))].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

async function load() {
  loading.value = true;
  error.value = '';
  try {
    const [d, a, i, l, t] = await Promise.all([
      api.get('/dashboard', { params: { range: range.value } }),
      api.get('/accounts'),
      api.get('/instances'),
      api.get('/alerts'),
      api.get('/telegram/status'),
    ]);
    dashboard.value = d.data;
    accounts.value = a.data;
    instances.value = i.data;
    alerts.value = l.data;
    telegram.value = t.data;
    telegramForm.value.chatId = t.data.chatId || telegramForm.value.chatId;
    if (!instances.value.some((x) => x.id === chartInstanceId.value)) {
      chartInstanceId.value = instances.value[0]?.id || '';
    }
  } catch (e) {
    error.value = e.response?.data?.message || e.message;
  } finally {
    loading.value = false;
  }
}
async function addAccount() {
  try {
    await api.post('/accounts', { ...form.value, regions: form.value.regions.split(',').map((x) => x.trim()).filter(Boolean) }, { timeout: 120000 });
    showAdd.value = false;
    form.value = emptyForm();
    await poll();
  } catch (e) {
    alert(e.response?.data?.message || e.message);
  }
}
async function testAccount(id) {
  try {
    const r = await api.post(`/accounts/${id}/test`);
    await poll();
    alert(`Kết nối thành công: ${r.data.instanceCount} instance tại ${r.data.region}. Đã đồng bộ dữ liệu.`);
  } catch (e) {
    alert(e.response?.data?.message || e.message);
  }
}
async function removeAccount(id) {
  if (!confirm('Xóa tài khoản AWS này khỏi hệ thống giám sát?')) return;
  try {
    await api.delete(`/accounts/${id}`);
    await load();
  } catch (e) {
    alert(e.response?.data?.message || e.message);
  }
}
async function poll() {
  try {
    await api.post('/monitoring/poll', null, { timeout: 120000 });
    await load();
  } catch (e) {
    alert(e.message);
  }
}
async function saveTelegram() {
  if (!telegramForm.value.chatId || (!telegramForm.value.botToken && !telegram.value.configured)) {
    alert('Nhập Bot Token và Chat ID.');
    return;
  }
  try {
    const r = await api.post('/telegram/config', telegramForm.value);
    telegram.value = r.data;
    telegramForm.value.botToken = '';
    telegramForm.value.chatId = r.data.chatId || telegramForm.value.chatId;
    alert('Đã lưu cấu hình Telegram.');
  } catch (e) {
    alert(e.response?.data?.message || e.message);
  }
}
async function testTelegram() {
  if (!telegramForm.value.chatId && !telegram.value.chatId) {
    alert('Nhập Chat ID để kiểm tra kết nối.');
    return;
  }
  if (!telegramForm.value.botToken && !telegram.value.configured) {
    alert('Nhập Bot Token để kiểm tra kết nối.');
    return;
  }
  try {
    const r = await api.post('/telegram/test', {
      botToken: telegramForm.value.botToken,
      chatId: telegramForm.value.chatId || telegram.value.chatId,
    });
    alert(`Kết nối Telegram thành công: @${r.data.username}. Đã gửi tin thử tới ${r.data.chatIds.join(', ')}.`);
  } catch (e) {
    alert(e.response?.data?.message || e.message);
  }
}
async function openInstance(instance) {
  selected.value = instance;
  page.value = 'EC2 Instances';
  try {
    const r = await api.get(`/instances/${instance.id}/metrics`);
    selectedMetrics.value = r.data;
  } catch (e) {
    selectedMetrics.value = [];
    alert(e.response?.data?.message || e.message);
  }
}
function exportInstances() {
  downloadCsv('ec2-instances.csv', instances.value.map((x) => ({
    instanceId: x.awsInstanceId, name: x.name || '', account: x.account?.name || '', region: x.region, state: x.state, cpu: x.metrics?.[0]?.cpu ?? '',
  })));
}
function exportAlerts() {
  downloadCsv('alerts.csv', alerts.value.map((x) => ({
    createdAt: x.createdAt, severity: x.severity, account: x.account?.name || '', instance: x.instance?.awsInstanceId || '', message: x.message, status: x.status,
  })));
}

watch(range, load);
watch(autoRefresh, (on) => {
  clearInterval(timer);
  if (on) timer = setInterval(load, 60000);
});
onMounted(() => {
  load();
  timer = setInterval(load, 60000);
});
onUnmounted(() => clearInterval(timer));
</script>

<template>
  <div class="shell">
    <aside class="sidebar">
      <div class="brand">
        <div class="awsmark">aws<span>⌣</span></div>
        <div>
          <b>AWS Monitoring</b>
          <small>Multi-Account</small>
        </div>
      </div>
      <nav>
        <button v-for="n in nav" :key="n.name" :class="{ active: page === n.name }" @click="page = n.name; selected = null">
          <component :is="n.icon" :size="18" />{{ n.name }}
          <em v-if="n.name === 'Alerts' && dashboard.activeAlerts">{{ dashboard.activeAlerts }}</em>
        </button>
      </nav>
      <div class="sys">
        <b>System Status</b>
        <p><i class="ok"></i> Collector Service <strong>Running</strong></p>
        <p><i :class="accounts.length ? 'ok' : 'off'"></i> AWS Connection <strong>{{ accounts.length }}/{{ accounts.length }}</strong></p>
        <p><i :class="telegram.configured ? 'ok' : 'off'"></i> Telegram Bot <strong>{{ telegram.configured ? 'Connected' : 'Not set' }}</strong></p>
      </div>
      <div class="sidebar-foot">v1.0.0</div>
    </aside>

    <main class="main">
      <header class="topbar">
        <div>
          <h1>{{ titles[page][0] }}</h1>
          <p>{{ titles[page][1] }}</p>
        </div>
        <div class="topright">
          <div class="ranges">
            <button v-for="item in ranges" :key="item" :class="{ active: range === item }" @click="range = item">{{ item }}</button>
          </div>
          <button class="refresh" :class="{ on: autoRefresh }" @click="autoRefresh = !autoRefresh">
            <RefreshCw :size="14" /> Tự động: 1 phút
          </button>
          <div class="admin"><span><User :size="16" /></span> Admin</div>
        </div>
      </header>

      <section class="content">
        <div v-if="error" class="error">{{ error }} — kiểm tra API/database.</div>
        <div v-if="(dashboard.pollErrors || []).length" class="error">
          <div v-for="item in dashboard.pollErrors" :key="item">{{ item }}</div>
        </div>

        <template v-if="page === 'Dashboard'">
          <div class="kpis">
            <div class="kpi"><span class="purple"><Users /></span><div><small>AWS Accounts</small><strong>{{ dashboard.accounts ?? '—' }}</strong></div></div>
            <div class="kpi"><span class="blue"><Server /></span><div><small>EC2 Instances</small><strong>{{ dashboard.instances ?? '—' }}</strong></div></div>
            <div class="kpi"><span class="green"><Play /></span><div><small>Running</small><strong>{{ dashboard.running ?? '—' }} <em>{{ fmt(runningPct) }}%</em></strong></div></div>
            <div class="kpi"><span class="slate"><Square /></span><div><small>Stopped</small><strong>{{ dashboard.stopped ?? '—' }}</strong></div></div>
            <div class="kpi"><span class="red"><AlertTriangle /></span><div><small>Alerts</small><strong>{{ dashboard.activeAlerts ?? '—' }}</strong></div></div>
            <div class="kpi"><span class="blue"><MapPin /></span><div><small>Regions</small><strong>{{ dashboard.regions ?? '—' }}</strong></div></div>
          </div>

          <div class="split">
            <div class="panel">
              <div class="panelhead"><h3>Tình trạng EC2 theo tài khoản</h3><button class="secondary small" @click="poll"><RefreshCw :size="14" /> Đồng bộ ngay</button></div>
              <p class="hint tablehint">Bấm một dòng để xem biểu đồ CPU/Network của instance đó.</p>
              <div class="tablewrap">
                <table>
                  <thead><tr><th>Tài khoản AWS</th><th>Region</th><th>Instance</th><th>Running</th><th>CPU TB</th><th>Traffic In</th><th>Traffic Out</th><th>Trạng thái</th></tr></thead>
                  <tbody>
                    <tr v-for="a in dashboard.accountsSummary || []" :key="a.id" class="clickable" :class="{ active: accountInstance(a.id)?.id === chartInstanceId }" @click="focusInstance(accountInstance(a.id))">
                      <td>{{ a.name }}</td>
                      <td><span class="regiontag">{{ regionMark(a.regions.split(',')[0].trim()) }} {{ a.regions }}</span></td>
                      <td>{{ accountInstance(a.id)?.name || a.instances }}</td>
                      <td>{{ a.running }}</td>
                      <td>{{ fmt(a.cpu) }}%</td>
                      <td>{{ fmt(a.trafficIn, 1) }} Mbps</td>
                      <td>{{ fmt(a.trafficOut, 1) }} Mbps</td>
                      <td><span :class="['pill', a.status === 'Healthy' ? 'ok' : 'warn']">{{ a.status === 'Healthy' ? 'Healthy' : 'Warning' }}</span></td>
                    </tr>
                    <tr v-if="!(dashboard.accountsSummary || []).length"><td colspan="8" class="empty">Chưa có tài khoản AWS. Thêm tài khoản ở trang Accounts.</td></tr>
                  </tbody>
                </table>
              </div>
            </div>
            <div class="panel donutpanel">
              <div class="panelhead"><h3>Phân bổ instance</h3></div>
              <div class="donutwrap">
                <div class="donut">
                  <Doughnut :data="doughnutData" :options="doughnutOptions" />
                  <div class="donutcenter"><b>{{ dashboard.instances ?? 0 }}</b><small>Instances</small></div>
                </div>
                <ul>
                  <li><i class="ok"></i> Running <b>{{ dashboard.running ?? 0 }} ({{ fmt(runningPct) }}%)</b></li>
                  <li><i class="off"></i> Stopped <b>{{ dashboard.stopped ?? 0 }}</b></li>
                </ul>
              </div>
            </div>
          </div>

          <div class="toolbar">
            <label class="picker">Instance
              <select v-model="chartInstanceId">
                <option v-for="item in instances" :key="item.id" :value="item.id">{{ instanceLabel(item) }}</option>
              </select>
            </label>
          </div>
          <div class="charts">
            <div class="panel chartpanel">
              <div class="panelhead"><h3>CPU Utilization · {{ chartInstanceLabel }}</h3><span class="badge">{{ fmt(chartCpu, 2) }}%</span></div>
              <div class="chart"><Line :data="cpuChart" :options="cpuOptions" /></div>
            </div>
            <div class="panel chartpanel">
              <div class="panelhead"><h3>Network Traffic · {{ chartInstanceLabel }}</h3><small>Download (In) / Upload (Out)</small></div>
              <div class="chart"><Line :data="trafficChart" :options="lineOptions" /></div>
            </div>
          </div>

          <div class="bottom">
            <div class="panel">
              <div class="panelhead"><h3>Tài nguyên tổng quan</h3></div>
              <div class="gauges">
                <div class="gauge"><div class="arc" :style="gaugeStyle(chartCpu, '#2f80ed')"><Cpu :size="16" /></div><b>CPU</b><strong>{{ fmt(chartCpu) }}%</strong><small>{{ chartInstanceLabel }}</small></div>
                <div class="gauge muted"><div class="arc emptyarc"><MemoryStick :size="16" /></div><b>RAM</b><strong>—</strong><small>Cần CloudWatch Agent</small></div>
                <div class="gauge muted"><div class="arc emptyarc"><HardDrive :size="16" /></div><b>Disk</b><strong>—</strong><small>Cần CloudWatch Agent</small></div>
              </div>
            </div>
            <div class="panel">
              <div class="panelhead"><h3>Top 5 instance sử dụng CPU cao</h3></div>
              <div class="toplist">
                <div v-for="item in dashboard.topCpu || []" :key="item.id" class="toprow" @click="focusInstance(item)">
                  <span class="mono">{{ item.awsInstanceId }}</span>
                  <div class="bar"><i :style="{ width: `${Math.min(item.cpu || 0, 100)}%` }" :class="{ hot: item.cpu >= 85, mid: item.cpu >= 70 && item.cpu < 85 }"></i></div>
                  <b>{{ fmt(item.cpu) }}%</b>
                </div>
                <p v-if="!(dashboard.topCpu || []).length" class="empty">Chưa có mẫu CPU.</p>
              </div>
            </div>
            <div class="panel">
              <div class="panelhead"><h3>Lịch sử cảnh báo gần đây</h3><button class="textbtn" @click="page = 'Alerts'">Xem tất cả →</button></div>
              <div class="alertlist">
                <div v-for="a in dashboard.recentAlerts || []" :key="a.id" class="alertrow">
                  <span :class="['dot', a.status === 'RESOLVED' ? 'ok' : a.severity.toLowerCase()]"></span>
                  <div><b>{{ a.message }}</b><small>{{ a.account?.name }} · {{ a.instance?.awsInstanceId || '—' }}</small></div>
                  <time>{{ new Date(a.createdAt).toLocaleString() }}</time>
                </div>
                <p v-if="!(dashboard.recentAlerts || []).length" class="empty">Chưa có cảnh báo.</p>
              </div>
            </div>
          </div>
        </template>

        <template v-else-if="page === 'Accounts'">
          <div class="toolbar">
            <input v-model="search" class="searchbox" placeholder="Tìm tài khoản..." />
            <button class="primary" @click="showAdd = !showAdd"><Plus :size="16" /> Thêm tài khoản AWS</button>
          </div>
          <div v-if="showAdd" class="panel formpanel">
            <h3>Thêm tài khoản AWS</h3>
            <div class="formgrid">
              <label>Alias<input v-model="form.name" placeholder="AWS-HK-01" /></label>
              <label>Account ID 12 số<input v-model="form.accountId" placeholder="123456789012" /></label>
              <label class="wide">Cách xác thực
                <select v-model="form.authType">
                  <option value="accessKey">Access Key</option>
                  <option value="role">IAM Role</option>
                </select>
              </label>
              <template v-if="form.authType === 'accessKey'">
                <label>Access Key ID<input v-model="form.accessKeyId" placeholder="AKIA..." autocomplete="off" /></label>
                <label>Secret Access Key<input v-model="form.secretAccessKey" type="password" placeholder="Secret Access Key" autocomplete="new-password" /></label>
              </template>
              <template v-else>
                <label>IAM Role ARN<input v-model="form.roleArn" placeholder="arn:aws:iam::123456789012:role/MonitoringReadOnly" /></label>
                <label>External ID<input v-model="form.externalId" placeholder="External ID duy nhất" /></label>
              </template>
              <label class="wide">Regions<input v-model="form.regions" placeholder="ap-east-1, ap-southeast-1" /></label>
            </div>
            <p class="hint">Access Key nên gắn policy chỉ đọc EC2/CloudWatch. Secret được mã hóa khi lưu.</p>
            <div class="actions">
              <button class="secondary" @click="showAdd = false">Hủy</button>
              <button class="primary" @click="addAccount">Lưu tài khoản</button>
            </div>
          </div>
          <div class="panel">
            <div class="tablewrap">
              <table>
                <thead><tr><th>Tên</th><th>Account ID</th><th>Xác thực</th><th>Regions</th><th>Instances</th><th></th></tr></thead>
                <tbody>
                  <tr v-for="a in accounts.filter((x) => `${x.name} ${x.accountId}`.toLowerCase().includes(search.toLowerCase()))" :key="a.id">
                    <td>{{ a.name }}</td>
                    <td>{{ a.accountId }}</td>
                    <td class="mono">{{ a.authType === 'accessKey' ? a.accessKeyId : a.roleArn }}</td>
                    <td>{{ a.regions }}</td>
                    <td>{{ a._count?.instances || 0 }}</td>
                    <td class="rowactions">
                      <button class="secondary small" @click="testAccount(a.id)">Kiểm tra kết nối</button>
                      <button class="secondary small danger" @click="removeAccount(a.id)"><Trash2 :size="13" /> Xóa</button>
                    </td>
                  </tr>
                  <tr v-if="!accounts.length"><td colspan="6" class="empty">Chưa có tài khoản AWS.</td></tr>
                </tbody>
              </table>
            </div>
          </div>
        </template>

        <template v-else-if="page === 'EC2 Instances'">
          <div class="toolbar">
            <input v-model="search" class="searchbox" placeholder="Tìm instance, tài khoản..." />
            <button class="secondary" @click="poll"><RefreshCw :size="14" /> Đồng bộ ngay</button>
          </div>
          <div class="panel">
            <div class="tablewrap">
              <table>
                <thead><tr><th>Instance ID</th><th>Tên</th><th>Tài khoản</th><th>Region</th><th>Trạng thái</th><th>Loại</th><th>Private IP</th><th>CPU</th></tr></thead>
                <tbody>
                  <tr v-for="i in filteredInstances" :key="i.id" class="clickable" @click="openInstance(i)">
                    <td class="mono">{{ i.awsInstanceId }}</td>
                    <td>{{ i.name || '—' }}</td>
                    <td>{{ i.account?.name }}</td>
                    <td>{{ i.region }}</td>
                    <td><span :class="['pill', i.state === 'running' ? 'ok' : 'warn']">{{ i.state }}</span></td>
                    <td>{{ i.instanceType }}</td>
                    <td>{{ i.privateIp || '—' }}</td>
                    <td>{{ fmt(i.metrics?.[0]?.cpu) }}%</td>
                  </tr>
                  <tr v-if="!filteredInstances.length"><td colspan="8" class="empty">Chưa có EC2. Thêm tài khoản rồi đồng bộ.</td></tr>
                </tbody>
              </table>
            </div>
          </div>
          <div v-if="selected" class="panel">
            <div class="panelhead"><h3>{{ selected.account?.name }} · {{ selected.name || selected.awsInstanceId }}</h3><button class="textbtn" @click="selected = null">Đóng</button></div>
            <div class="chart"><Line :data="selectedChart" :options="selectedChartOptions" /></div>
          </div>
        </template>

        <template v-else-if="page === 'Metrics & Charts'">
          <div class="toolbar">
            <label class="picker">Instance
              <select v-model="chartInstanceId">
                <option v-for="item in instances" :key="item.id" :value="item.id">{{ instanceLabel(item) }}</option>
              </select>
            </label>
          </div>
          <div class="charts">
            <div class="panel chartpanel"><div class="panelhead"><h3>CPU Utilization · {{ chartInstanceLabel }}</h3><span class="badge">{{ fmt(chartCpu, 2) }}%</span></div><div class="chart"><Line :data="cpuChart" :options="cpuOptions" /></div></div>
            <div class="panel chartpanel"><div class="panelhead"><h3>Network In / Out · {{ chartInstanceLabel }}</h3></div><div class="chart"><Line :data="trafficChart" :options="lineOptions" /></div></div>
          </div>
          <div class="panel">
            <div class="tablewrap">
              <table>
                <thead><tr><th>Instance</th><th>Tài khoản</th><th>Region</th><th>CPU %</th><th>Network In</th><th>Network Out</th></tr></thead>
                <tbody>
                  <tr v-for="i in filteredInstances" :key="i.id" class="clickable" @click="focusInstance(i)">
                    <td>{{ i.name || i.awsInstanceId }}</td>
                    <td>{{ i.account?.name }}</td>
                    <td>{{ i.region }}</td>
                    <td>{{ fmt(i.metrics?.[0]?.cpu) }}</td>
                    <td>{{ fmt(i.metrics?.[0]?.networkInMbps, 2) }} Mbps</td>
                    <td>{{ fmt(i.metrics?.[0]?.networkOutMbps, 2) }} Mbps</td>
                  </tr>
                  <tr v-if="!filteredInstances.length"><td colspan="6" class="empty">Chưa có mẫu traffic.</td></tr>
                </tbody>
              </table>
            </div>
          </div>
        </template>

        <template v-else-if="page === 'Alerts'">
          <div class="panel">
            <div class="panelhead"><h3>Lịch sử cảnh báo</h3><span>{{ alerts.length }} bản ghi</span></div>
            <div class="tablewrap">
              <table>
                <thead><tr><th>Thời gian</th><th>Mức độ</th><th>Tài khoản</th><th>Instance</th><th>Nội dung</th><th>Trạng thái</th></tr></thead>
                <tbody>
                  <tr v-for="a in alerts" :key="a.id">
                    <td>{{ new Date(a.createdAt).toLocaleString() }}</td>
                    <td><span :class="['pill', a.severity.toLowerCase()]">{{ a.severity }}</span></td>
                    <td>{{ a.account?.name }}</td>
                    <td>{{ a.instance?.awsInstanceId || '—' }}</td>
                    <td>{{ a.message }}</td>
                    <td>{{ a.status }}</td>
                  </tr>
                  <tr v-if="!alerts.length"><td colspan="6" class="empty">Chưa có lịch sử cảnh báo.</td></tr>
                </tbody>
              </table>
            </div>
          </div>
        </template>

        <template v-else-if="page === 'Telegram Bot'">
          <div class="panel telegram">
            <div class="telegramicon"><Send /></div>
            <div>
              <h2>Telegram notifications</h2>
              <p>Gửi một lần khi cảnh báo phát sinh và một lần khi phục hồi.</p>
              <span :class="telegram.configured ? 'healthy' : 'warntext'">{{ telegram.configured ? '● Đã cấu hình Telegram' : '● Cần cấu hình Bot Token và Chat ID' }}</span>
            </div>
          </div>
          <div class="panel formpanel">
            <h3>Thêm tài khoản Telegram</h3>
            <div class="formgrid">
              <label>Bot Token<input v-model="telegramForm.botToken" type="password" :placeholder="telegram.botToken || '123456:ABC-DEF...'" autocomplete="new-password" /></label>
              <label>Chat ID<input v-model="telegramForm.chatId" placeholder="123456789 hoặc nhiều ID, cách nhau bởi dấu phẩy" /></label>
            </div>
            <p class="hint">Lấy Bot Token từ BotFather. Chat ID lấy sau khi nhắn cho bot hoặc thêm bot vào group. Có thể nhập nhiều Chat ID.</p>
            <div class="actions">
              <button class="secondary" @click="testTelegram">Kiểm tra kết nối</button>
              <button class="primary" @click="saveTelegram">Lưu Telegram</button>
            </div>
          </div>
        </template>

        <template v-else-if="page === 'Reports'">
          <div class="panel guide">
            <h3>Xuất báo cáo</h3>
            <p>File CSV lấy từ dữ liệu đang lưu: {{ instances.length }} instance, {{ alerts.length }} cảnh báo.</p>
            <div class="actions">
              <button class="primary" @click="exportInstances">Tải danh sách EC2</button>
              <button class="secondary" @click="exportAlerts">Tải lịch sử cảnh báo</button>
            </div>
          </div>
        </template>

        <template v-else>
          <div class="panel guide">
            <h3>Cài đặt giám sát</h3>
            <p>Ngưỡng CPU mặc định: 85% · Ngưỡng mạng: 100 Mbps · Thu thập mỗi 1 phút.</p>
            <p>Mỗi tài khoản dùng IAM Role cross-account kèm External ID. Dashboard chỉ đọc inventory EC2 và CloudWatch.</p>
            <p class="warntext">Bật xác thực và HTTPS trước khi đưa dashboard ra Internet.</p>
          </div>
          <div class="panel permission-page">
            <h3>Mô hình quyền chỉ đọc</h3>
            <ul>
              <li>Được phép: DescribeInstances, DescribeInstanceStatus, GetMetricData và API đọc liên quan.</li>
              <li>Không được phép: start, stop, reboot, terminate, đổi security group hay mọi thao tác ghi.</li>
              <li>Credential: phiên STS AssumeRole tạm thời, không lưu AWS access key dài hạn.</li>
            </ul>
          </div>
        </template>
      </section>
    </main>
  </div>
</template>
