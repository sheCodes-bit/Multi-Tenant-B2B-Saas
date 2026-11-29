(function () {
  const { useState, useEffect } = React;
  const h = React.createElement;

  function formatMoney(cents) {
    return '$' + ((Number(cents) || 0) / 100).toFixed(2);
  }

  function App() {
    const [email, setEmail] = useState('alice@tenant-a.com');
    const [password, setPassword] = useState('TenantA@123!');
    const [token, setToken] = useState('');
    const [user, setUser] = useState(null);
    const [headerOverride, setHeaderOverride] = useState('');
    const [authError, setAuthError] = useState('');

    const [products, setProducts] = useState([]);
    const [selectedProductId, setSelectedProductId] = useState('');
    const [quantity, setQuantity] = useState(1);
    const [customerName, setCustomerName] = useState('Enterprise Renewal');
    const [orderResponse, setOrderResponse] = useState(null);

    const [orders, setOrders] = useState([]);
    const [slowMetrics, setSlowMetrics] = useState(null);
    const [fastMetrics, setFastMetrics] = useState(null);
    const [loadingOrders, setLoadingOrders] = useState(false);

    const [probeOrderId, setProbeOrderId] = useState('');
    const [probeResult, setProbeResult] = useState(null);

    const [invoiceResult, setInvoiceResult] = useState(null);

    function authHeaders(extra = {}) {
      const headers = { 'Content-Type': 'application/json', ...extra };
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
      if (headerOverride.trim()) {
        headers['x-tenant-id'] = headerOverride.trim();
      }
      return headers;
    }

    async function handleLogin(targetEmail, targetPassword) {
      setAuthError('');
      try {
        const res = await fetch('/api/v1/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: targetEmail ?? email,
            password: targetPassword ?? password,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          setAuthError(data.error || 'Login failed');
          return;
        }
        setToken(data.token);
        setUser(data.user);
        setHeaderOverride('');
      } catch (err) {
        setAuthError(err.message);
      }
    }

    async function loadProducts() {
      if (!token && !headerOverride.trim()) return;
      const res = await fetch('/api/v1/products', { headers: authHeaders() });
      const data = await res.json();
      if (res.ok && Array.isArray(data.products)) {
        setProducts(data.products);
        if (data.products.length > 0) {
          setSelectedProductId(String(data.products[0].id));
        }
      }
    }

    async function fetchOrdersBench(mode) {
      setLoadingOrders(true);
      try {
        const endpoint = mode === 'slow' ? '/orders-slow?limit=50' : '/orders-fast?limit=50';
        const res = await fetch(endpoint, { headers: authHeaders() });
        const data = await res.json();
        if (!res.ok) {
          setAuthError(data.error || 'Failed to fetch orders');
          return;
        }
        setOrders(data.orders || []);
        const summary = {
          durationMs: data.durationMs,
          queryCount: data.queryCount,
          count: data.count,
        };
        if (mode === 'slow') setSlowMetrics(summary);
        else setFastMetrics(summary);
      } finally {
        setLoadingOrders(false);
      }
    }

    async function handleCreateOrder(e) {
      e.preventDefault();
      setOrderResponse(null);
      const res = await fetch('/api/v1/orders', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          customerName,
          items: [{ productId: Number(selectedProductId), quantity: Number(quantity) }],
        }),
      });
      const data = await res.json();
      setOrderResponse({ status: res.status, data });
      if (res.ok) {
        fetchOrdersBench('fast');
        setTimeout(loadProducts, 800);
      }
    }

    async function handleIsolationProbe() {
      if (!probeOrderId.trim()) return;
      const res = await fetch(`/api/v1/orders/${encodeURIComponent(probeOrderId.trim())}`, {
        headers: authHeaders(),
      });
      const data = await res.json();
      setProbeResult({ status: res.status, data });
    }

    async function handleMockEmailInvoice() {
      const tenant = user?.tenantId || headerOverride.trim() || 'tenant-a';
      const res = await fetch(`/api/invoice?tenantId=${encodeURIComponent(tenant)}&mode=email`, {
        headers: authHeaders(),
      });
      const data = await res.json();
      setInvoiceResult({
        status: res.status,
        coldStartHeader: res.headers.get('X-Cold-Start'),
        executionMsHeader: res.headers.get('X-Execution-Ms'),
        invocationHeader: res.headers.get('X-Invocation-Count'),
        data,
      });
    }

    function handleOpenPdfInvoice() {
      const tenant = user?.tenantId || headerOverride.trim() || 'tenant-a';
      const firstOrderId = orders[0]?.id ? `&orderId=${orders[0].id}` : '';
      window.open(`/api/invoice?tenantId=${encodeURIComponent(tenant)}${firstOrderId}`, '_blank');
    }

    useEffect(() => {
      if (token) {
        loadProducts();
        fetchOrdersBench('fast');
      }
    }, [token]);

    return h(
      'div',
      { className: 'container' },
      // Header
      h(
        'header',
        { className: 'header' },
        h(
          'div',
          null,
          h('h1', null, 'Multi-Tenant B2B SaaS Control Plane'),
          h(
            'div',
            { className: 'subtitle' },
            'Shared PostgreSQL + Single DAL + KafkaJS (Redpanda) + Serverless PDF Invoices'
          )
        ),
        h(
          'div',
          { className: 'row' },
          user
            ? h(
                'span',
                { className: `badge ${user.tenantId}` },
                `Active Tenant: ${user.tenantName} (${user.tenantId})`
              )
            : h('span', { className: 'badge' }, 'Not Authenticated')
        )
      ),

      // Top Grid: Auth + Isolation Probe
      h(
        'div',
        { className: 'grid' },
        // Login card
        h(
          'section',
          { className: 'card' },
          h('h2', null, '1. Tenant JWT Authentication'),
          h(
            'div',
            { className: 'row', style: { marginBottom: '10px' } },
            h(
              'button',
              {
                type: 'button',
                className: 'secondary',
                onClick: () => {
                  setEmail('alice@tenant-a.com');
                  setPassword('TenantA@123!');
                  handleLogin('alice@tenant-a.com', 'TenantA@123!');
                },
              },
              'Quick Login: Tenant A (Alice)'
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'secondary',
                onClick: () => {
                  setEmail('bob@tenant-b.com');
                  setPassword('TenantB@123!');
                  handleLogin('bob@tenant-b.com', 'TenantB@123!');
                },
              },
              'Quick Login: Tenant B (Bob)'
            )
          ),
          h(
            'div',
            { className: 'row' },
            h(
              'div',
              { className: 'field' },
              h('label', null, 'Email'),
              h('input', {
                value: email,
                onChange: (e) => setEmail(e.target.value),
              })
            ),
            h(
              'div',
              { className: 'field' },
              h('label', null, 'Password'),
              h('input', {
                type: 'password',
                value: password,
                onChange: (e) => setPassword(e.target.value),
              })
            )
          ),
          h(
            'div',
            { className: 'row' },
            h(
              'button',
              { type: 'button', onClick: () => handleLogin() },
              'Sign In & Issue JWT'
            ),
            h(
              'div',
              { className: 'field', style: { marginBottom: 0 } },
              h('input', {
                placeholder: 'Optional x-tenant-id header override test',
                value: headerOverride,
                onChange: (e) => setHeaderOverride(e.target.value),
              })
            )
          ),
          authError && h('div', { className: 'alert error' }, authError),
          token &&
            h('div', { className: 'code-box' }, `JWT Bearer: ${token.slice(0, 72)}...`)
        ),

        // Isolation Probe & Serverless Invoice Card
        h(
          'section',
          { className: 'card' },
          h('h2', null, '2. Tenant Isolation & Serverless Invoice'),
          h(
            'div',
            { className: 'row' },
            h('input', {
              placeholder: 'Order ID to probe (e.g. Tenant B order ID)',
              value: probeOrderId,
              onChange: (e) => setProbeOrderId(e.target.value),
              style: { flex: 1 },
            }),
            h(
              'button',
              {
                type: 'button',
                className: 'warn',
                onClick: handleIsolationProbe,
                disabled: !token && !headerOverride,
              },
              'Probe GET /api/v1/orders/:id'
            )
          ),
          probeResult &&
            h(
              'div',
              { className: 'code-box' },
              `HTTP ${probeResult.status}\n${JSON.stringify(probeResult.data, null, 2)}`
            ),
          h('hr', { style: { borderColor: '#334155', margin: '14px 0' } }),
          h(
            'div',
            { className: 'row' },
            h(
              'button',
              { type: 'button', className: 'success', onClick: handleOpenPdfInvoice },
              'Download PDF Invoice (/api/invoice)'
            ),
            h(
              'button',
              { type: 'button', className: 'secondary', onClick: handleMockEmailInvoice },
              'Mock Email + Cold-Start Telemetry'
            )
          ),
          invoiceResult &&
            h(
              'div',
              { className: 'code-box' },
              `Headers -> X-Cold-Start: ${invoiceResult.coldStartHeader} | X-Execution-Ms: ${invoiceResult.executionMsHeader} | X-Invocation-Count: ${invoiceResult.invocationHeader}\n${JSON.stringify(invoiceResult.data, null, 2)}`
            )
        )
      ),

      // Order Creation + Inventory
      h(
        'section',
        { className: 'card', style: { marginBottom: '16px' } },
        h('h2', null, '3. Place Async Order (POST /api/v1/orders -> 202 Accepted -> Kafka)'),
        h(
          'form',
          { onSubmit: handleCreateOrder, className: 'row' },
          h(
            'div',
            { className: 'field' },
            h('label', null, 'Product (Tenant-Scoped Inventory)'),
            h(
              'select',
              {
                value: selectedProductId,
                onChange: (e) => setSelectedProductId(e.target.value),
              },
              products.map((p) =>
                h(
                  'option',
                  { key: p.id, value: p.id },
                  `${p.name} (${formatMoney(p.price_cents)}) — Stock: ${p.stock}`
                )
              )
            )
          ),
          h(
            'div',
            { className: 'field', style: { maxWidth: '110px' } },
            h('label', null, 'Qty'),
            h('input', {
              type: 'number',
              min: 1,
              value: quantity,
              onChange: (e) => setQuantity(e.target.value),
            })
          ),
          h(
            'div',
            { className: 'field' },
            h('label', null, 'Customer Name'),
            h('input', {
              value: customerName,
              onChange: (e) => setCustomerName(e.target.value),
            })
          ),
          h(
            'button',
            { type: 'submit', disabled: !selectedProductId },
            'Submit Order (202)'
          )
        ),
        orderResponse &&
          h(
            'div',
            { className: 'code-box' },
            `HTTP ${orderResponse.status}\n${JSON.stringify(orderResponse.data, null, 2)}`
          )
      ),

      // N+1 vs JOIN Benchmark & Orders Table
      h(
        'section',
        { className: 'card' },
        h(
          'div',
          { className: 'row', style: { justifyContent: 'space-between' } },
          h('h2', { style: { margin: 0 } }, '4. Orders & Query Performance (/orders-slow vs /orders-fast)'),
          h(
            'div',
            { className: 'row' },
            h(
              'button',
              {
                type: 'button',
                className: 'warn',
                disabled: loadingOrders || (!token && !headerOverride),
                onClick: () => fetchOrdersBench('slow'),
              },
              'Run /orders-slow (N+1)'
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'success',
                disabled: loadingOrders || (!token && !headerOverride),
                onClick: () => fetchOrdersBench('fast'),
              },
              'Run /orders-fast (JOIN json_agg)'
            )
          )
        ),
        h(
          'div',
          { className: 'kpi-grid' },
          h(
            'div',
            { className: 'kpi' },
            h('div', { className: 'label' }, '/orders-slow (N+1)'),
            h(
              'div',
              { className: 'value' },
              slowMetrics ? `${slowMetrics.durationMs} ms (${slowMetrics.queryCount} queries)` : '—'
            )
          ),
          h(
            'div',
            { className: 'kpi' },
            h('div', { className: 'label' }, '/orders-fast (Single JOIN)'),
            h(
              'div',
              { className: 'value' },
              fastMetrics ? `${fastMetrics.durationMs} ms (${fastMetrics.queryCount} query)` : '—'
            )
          )
        ),
        h(
          'div',
          { className: 'table-wrap' },
          h(
            'table',
            null,
            h(
              'thead',
              null,
              h(
                'tr',
                null,
                h('th', null, 'ID'),
                h('th', null, 'Order #'),
                h('th', null, 'Tenant'),
                h('th', null, 'Customer'),
                h('th', null, 'Status'),
                h('th', null, 'Items'),
                h('th', null, 'Total')
              )
            ),
            h(
              'tbody',
              null,
              orders.slice(0, 20).map((ord) =>
                h(
                  'tr',
                  { key: ord.id },
                  h('td', null, ord.id),
                  h('td', null, ord.order_number),
                  h('td', null, ord.tenant_id),
                  h('td', null, ord.customer_name),
                  h('td', null, ord.status),
                  h('td', null, (ord.items || []).length),
                  h('td', null, formatMoney(ord.total_cents))
                )
              )
            )
          )
        )
      )
    );
  }

  ReactDOM.createRoot(document.getElementById('root')).render(h(App));
})();
