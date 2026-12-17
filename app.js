require('dotenv').config();
const express = require('express');
const bodyParser = require('body-parser');
const crypto = require('crypto');
const { Pool } = require('pg');
const { MercadoPagoConfig, Payment, Preference } = require('mercadopago');
const session = require('express-session');
const fs = require('fs');
const path = require('path');
const multer = require('multer');

// Configuração do Multer para upload de imagens
const storage = multer.diskStorage({
	destination: function (req, file, cb) {
		const dir = './public/images/produtos';
		if (!fs.existsSync(dir)) {
			fs.mkdirSync(dir, { recursive: true });
		}
		cb(null, dir);
	},
	filename: function (req, file, cb) {
		const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
		cb(null, uniqueSuffix + path.extname(file.originalname));
	}
});
const upload = multer({ storage: storage });

// Função auxiliar para deletar arquivos locais enviados pelo admin (apenas em /images/produtos/)
function deleteLocalFile(filePath) {
	if (filePath && filePath.startsWith('/images/produtos/')) {
		const relativePath = filePath.replace(/^\/images\//, '');
		const absolutePath = path.join(__dirname, 'public', 'images', relativePath);
		if (fs.existsSync(absolutePath)) {
			try {
				fs.unlinkSync(absolutePath);
				console.log(`Arquivo deletado com sucesso: ${absolutePath}`);
			} catch (err) {
				console.error(`Erro ao deletar arquivo: ${absolutePath}`, err);
			}
		}
	}
}

function getClientIp(req) {
	let ip = req.headers['cf-connecting-ip'] || 
	         req.headers['x-forwarded-for'] || 
	         req.headers['x-real-ip'] || 
	         req.ip || 
	         (req.socket ? req.socket.remoteAddress : '') || 
	         '';
	if (ip.includes(',')) {
		ip = ip.split(',')[0].trim();
	}
	if (ip.startsWith('::ffff:')) {
		ip = ip.substring(7);
	}
	if (ip === '::1' || ip === '0.0.0.0') {
		ip = '127.0.0.1';
	}
	return ip;
}



function dbProductToJsProduct(row) {
	if (!row) return null;
	return {
		id: row.id,
		name: row.name,
		priceBefore: row.price_before ? Number(row.price_before) : 0,
		price: Number(row.price),
		priceUpsell: row.price_upsell ? Number(row.price_upsell) : '',
		urlProduto: row.url_produto || '',
		tutorialVideo: row.tutorial_video || '',
		moreInfo: row.more_info || '',
		image: row.image || '',
		thumbs: typeof row.thumbs === 'string' ? JSON.parse(row.thumbs) : (row.thumbs || []),
		development: row.development || '',
		nameSoft: row.name_soft || '',
		version: row.version || '',
		licence: row.licence || '',
		formart: row.formart || '',
		description: row.description || '',
		orderbump: row.orderbump || '',
		upsell: row.upsell || '',
		relationProducts: typeof row.relation_products === 'string' ? JSON.parse(row.relation_products) : (row.relation_products || []),
		pinions: typeof row.pinions === 'string' ? JSON.parse(row.pinions) : (row.pinions || []),
		questions: typeof row.questions === 'string' ? JSON.parse(row.questions) : (row.questions || []),
		active: row.active !== false,
		emailMessage: row.email_message || '',
		categoryId: row.category_id || null,
		systemType: row.system_type || '',
		externalCheckoutUrl: row.external_checkout_url || '',
		relevanceOrder: row.relevance_order !== undefined ? parseInt(row.relevance_order) : 0
	};
}

async function getAllProducts() {
	const { rows } = await pool.query(`
		SELECT p.*, c.name as category_name 
		FROM products p
		LEFT JOIN categories c ON p.category_id = c.id
		ORDER BY p.relevance_order DESC, p.id ASC
	`);
	return rows.map(row => {
		const p = dbProductToJsProduct(row);
		if (p) p.categoryName = row.category_name || '';
		return p;
	});
}

async function getActiveProducts() {
	const { rows } = await pool.query(`
		SELECT p.*, c.name as category_name 
		FROM products p
		LEFT JOIN categories c ON p.category_id = c.id
		WHERE p.active = true 
		ORDER BY p.relevance_order DESC, p.id ASC
	`);
	return rows.map(row => {
		const p = dbProductToJsProduct(row);
		if (p) p.categoryName = row.category_name || '';
		return p;
	});
}

async function getProductById(id) {
	if (!id) return null;
	const { rows } = await pool.query(`
		SELECT p.*, c.name as category_name 
		FROM products p
		LEFT JOIN categories c ON p.category_id = c.id
		WHERE p.id = $1
	`, [id]);
	if (rows.length === 0) return null;
	const p = dbProductToJsProduct(rows[0]);
	if (p) p.categoryName = rows[0].category_name || '';
	return p;
}

async function getAllCategories() {
	const { rows } = await pool.query('SELECT * FROM categories ORDER BY name ASC');
	return rows;
}

async function getAllBanners() {
	const { rows } = await pool.query('SELECT * FROM banners ORDER BY sort_order ASC, id ASC');
	return rows;
}

async function getActiveBanners() {
	const { rows } = await pool.query('SELECT * FROM banners WHERE active = TRUE ORDER BY sort_order ASC, id ASC');
	return rows;
}

async function getNextProductId() {
	const { rows } = await pool.query('SELECT id FROM products ORDER BY id DESC LIMIT 1');
	if (rows.length === 0) return 'MLB2026030301';
	const lastId = rows[0].id;

	// Extrai a parte numérica do final do ID
	const match = lastId.match(/^(.*?)(\d+)$/);
	if (!match) return 'MLB2026030301';

	const prefix = match[1];
	const numberStr = match[2];
	const nextNumber = parseInt(numberStr) + 1;

	// Mantém o preenchimento de zeros à esquerda
	return prefix + nextNumber.toString().padStart(numberStr.length, '0');
}

const app = express();
app.set('trust proxy', true);
app.use(bodyParser.json({ type: ['application/json', 'text/plain', 'application/*+json'] }));
app.use(express.urlencoded({ extended: true }));
app.use(express.static('public'));
app.set('view engine', 'ejs');
app.set('views', 'views');

// Configuração de Sessão para o Admin
app.use(session({
	secret: process.env.SESSION_SECRET || 'compraslivre-segredo-super-forte-2026',
	resave: false,
	saveUninitialized: false,
	cookie: { maxAge: 24 * 60 * 60 * 1000 } // 24 horas
}));

// Injeta o cliente logado (área do cliente) em todas as views
app.use((req, res, next) => {
	res.locals.clientSession = (req.session && req.session.client) ? req.session.client : null;
	res.locals.formatBRL = formatBRL;
	next();
});

// Middleware de identificação da loja da plataforma + atribuição por link de afiliado
app.use(async (req, res, next) => {
	if (req.path.startsWith('/images') || req.path.startsWith('/js') || req.path.startsWith('/css') ||
		req.path === '/favicon.svg' || req.path === '/favicon.png' || req.path === '/favicon.ico') {
		return next();
	}
	try {
		// Link de afiliado: /r/<slug> → grava o código na sessão e redireciona
		const refPath = req.path.match(/^\/r\/([a-z0-9-]+)\/?$/i);
		if (refPath) {
			const slug = refPath[1].toLowerCase();
			const { rows } = await pool.query(
				`SELECT slug FROM stores
				 WHERE slug = $1 AND COALESCE(is_platform, FALSE) = FALSE AND COALESCE(active, TRUE) = TRUE`,
				[slug]
			);
			if (rows.length > 0 && req.session) req.session.referralStoreSlug = rows[0].slug;
			const to = (req.query && typeof req.query.to === 'string' && req.query.to.startsWith('/')) ? req.query.to : '/';
			if (req.session) return req.session.save(() => res.redirect(to));
			return res.redirect(to);
		}

		// Compatibilidade: ?ref=<slug> ou ?loja=<slug>
		const refQuery = (req.query && (req.query.ref || req.query.loja))
			? String(req.query.ref || req.query.loja).trim().toLowerCase()
			: '';
		if (refQuery && /^[a-z0-9-]+$/.test(refQuery) && req.session) {
			const { rows } = await pool.query(
				`SELECT slug FROM stores
				 WHERE slug = $1 AND COALESCE(is_platform, FALSE) = FALSE AND COALESCE(active, TRUE) = TRUE`,
				[refQuery]
			);
			if (rows.length > 0) req.session.referralStoreSlug = rows[0].slug;
		}

		// Atribuição (cliente indicador) válida da sessão
		let referralSlug = null;
		if (req.session && req.session.referralStoreSlug) {
			const { rows: refRows } = await pool.query(
				`SELECT slug FROM stores
				 WHERE slug = $1 AND COALESCE(is_platform, FALSE) = FALSE AND COALESCE(active, TRUE) = TRUE`,
				[req.session.referralStoreSlug]
			);
			if (refRows.length > 0) referralSlug = refRows[0].slug;
			else req.session.referralStoreSlug = null;
		}
		req.referralSlug = referralSlug;

		// Loja principal (plataforma): marca, configurações e Mercado Pago do dono
		let store = null;
		const { rows: platformRows } = await pool.query(
			'SELECT * FROM stores WHERE COALESCE(is_platform, FALSE) = TRUE ORDER BY id ASC LIMIT 1'
		);
		store = platformRows[0];
		if (!store) {
			const { rows: defaultRows } = await pool.query('SELECT * FROM stores WHERE slug = $1', ['compraslivre']);
			store = defaultRows[0];
		}
		if (!store) {
			const { rows: firstStoreRows } = await pool.query(
				'SELECT * FROM stores WHERE COALESCE(is_platform, FALSE) = FALSE ORDER BY id ASC LIMIT 1'
			);
			store = firstStoreRows[0];
		}
		if (!store) {
			const { rows: anyRows } = await pool.query('SELECT * FROM stores ORDER BY id ASC LIMIT 1');
			store = anyRows[0];
		}
		if (!store) {
			return res.status(404).send('Loja (Tenant) não configurada.');
		}
		req.store = store;
		res.locals.store = store;
		next();
	} catch (e) {
		console.error('Erro no middleware de tenant:', e);
		next(e);
	}
});

// Middleware para injetar informações de sessão no locals do painel administrativo
app.use('/admin', (req, res, next) => {
	if (req.session && req.session.admin) {
		res.locals.userRole = req.session.userRole || 'subadmin';
		res.locals.userStoreSlug = req.session.userStoreSlug || '';
	} else {
		res.locals.userRole = undefined;
		res.locals.userStoreSlug = undefined;
	}
	next();
});

// Middleware de helper global para imagens
app.use((req, res, next) => {
	res.locals.getImageUrl = function (imagePath) {
		if (!imagePath) return '/images/default.jpg';
		imagePath = imagePath.trim();
		if (imagePath.startsWith('http://') || imagePath.startsWith('https://') || imagePath.startsWith('data:')) {
			return imagePath;
		}
		if (imagePath.startsWith('/images/')) return imagePath;
		if (imagePath.startsWith('images/')) return '/' + imagePath;
		return '/images/' + imagePath;
	};
	next();
});

// Middleware de autenticação
function requireAuth(req, res, next) {
	if (req.session && req.session.admin) {
		return next();
	}
	return res.redirect('/admin/login');
}

// Middleware de autenticação para Administrador Global
function requireGlobalAdmin(req, res, next) {
	if (req.session && req.session.admin && req.session.userRole === 'admin') {
		return next();
	}
	return res.status(403).send('Acesso restrito ao administrador global.');
}

// Middleware de autenticação da área do cliente (afiliado)
function requireClient(req, res, next) {
	if (req.session && req.session.client && req.session.client.slug) {
		return next();
	}
	return res.redirect('/cliente/login');
}

// Senhas dos clientes: hash com scrypt (sem dependência externa)
function hashPassword(password) {
	const salt = crypto.randomBytes(16).toString('hex');
	const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
	return `scrypt$${salt}$${hash}`;
}

function verifyPassword(password, stored) {
	if (!stored) return false;
	const value = String(stored);
	const parts = value.split('$');
	if (parts.length !== 3 || parts[0] !== 'scrypt') {
		// Compatibilidade com senhas antigas em texto puro
		return String(password) === value;
	}
	try {
		const [, salt, hash] = parts;
		const computed = crypto.scryptSync(String(password), salt, 64).toString('hex');
		const a = Buffer.from(computed, 'hex');
		const b = Buffer.from(hash, 'hex');
		if (a.length !== b.length) return false;
		return crypto.timingSafeEqual(a, b);
	} catch (e) {
		return false;
	}
}

// Notificação de vendas no Telegram (bot do dono)
async function sendTelegramMessage(text) {
	const token = process.env.TELEGRAM_BOT_TOKEN;
	const chatId = process.env.TELEGRAM_CHAT_ID;
	if (!token || !chatId) return false;
	try {
		const resp = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				chat_id: chatId,
				text,
				parse_mode: 'HTML',
				disable_web_page_preview: true
			})
		});
		if (!resp.ok) {
			const body = await resp.text().catch(() => '');
			console.error('Telegram respondeu com erro:', resp.status, body);
			return false;
		}
		return true;
	} catch (err) {
		console.error('Erro ao enviar mensagem no Telegram:', err.message || err);
		return false;
	}
}

function formatBRL(cents) {
	return (Number(cents || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function escapeTelegram(value) {
	return String(value == null ? '' : value)
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;');
}

// Link de afiliado do cliente (rota /r/<slug> no domínio principal, sem subdomínios)
function getReferralUrl(req, slug) {
	const publicBase = getPublicBase(req);
	const envBase = String(process.env.BASE_URL_PUBLICA || '').trim().replace(/\/+$/, '');
	const base = (publicBase || envBase || '').replace(/\/+$/, '');
	if (!base) {
		const host = (req && req.get) ? String(req.get('host') || '').trim() : '';
		return host ? `${req.protocol || 'http'}://${host}/r/${encodeURIComponent(slug)}` : `/r/${encodeURIComponent(slug)}`;
	}
	return `${base}/r/${encodeURIComponent(slug)}`;
}

// Código do cliente indicador (atribuição de venda/comissão) para a requisição atual
function getAttributionSlug(req) {
	if (req && req.referralSlug) return req.referralSlug;
	return (req && req.store && req.store.slug) || 'compraslivre';
}

// DB Postgres
let pgHost = process.env.PGHOST;
if (pgHost === 'db' && !fs.existsSync('/.dockerenv') && !process.env.DOCKER_ENV) {
	pgHost = 'localhost';
}

const pool = new Pool(process.env.DATABASE_URL ? {
	connectionString: process.env.DATABASE_URL,
	ssl: process.env.PGSSLMODE === 'require' ? { rejectUnauthorized: false } : undefined
} : {
	host: pgHost,
	port: Number(process.env.PGPORT),
	user: process.env.PGUSER,
	password: process.env.PGPASSWORD,
	database: process.env.PGDATABASE
});

async function initSchema() {
	// 1. Tabela de Lojas (Tenants)
	await pool.query(`
		CREATE TABLE IF NOT EXISTS stores (
			id SERIAL PRIMARY KEY,
			slug TEXT UNIQUE NOT NULL,
			name TEXT NOT NULL,
			logo_url TEXT,
			mp_access_token TEXT NOT NULL,
			resend_api_key TEXT,
			resend_from TEXT,
			created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
		);
	`);

	// 2. Tabela de Usuários (Diferenciando Admin de Subadmin)
	await pool.query(`
		CREATE TABLE IF NOT EXISTS users (
			id SERIAL PRIMARY KEY,
			email TEXT UNIQUE NOT NULL,
			password TEXT NOT NULL,
			role TEXT NOT NULL DEFAULT 'subadmin', -- 'admin' ou 'subadmin'
			store_slug TEXT, -- Se for subadmin, indica a loja dele
			created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
		);
	`);

	// 2.5 Tabela de Categorias
	await pool.query(`
		CREATE TABLE IF NOT EXISTS categories (
			id SERIAL PRIMARY KEY,
			name TEXT NOT NULL UNIQUE
		);
	`);

	// 3. Tabela de Produtos (Migração do products.json)
	await pool.query(`
		CREATE TABLE IF NOT EXISTS products (
			id TEXT PRIMARY KEY,
			name TEXT NOT NULL,
			price_before NUMERIC DEFAULT 0,
			price NUMERIC NOT NULL,
			price_upsell NUMERIC,
			url_produto TEXT,
			tutorial_video TEXT,
			more_info TEXT,
			image TEXT,
			thumbs JSONB DEFAULT '[]'::jsonb,
			development TEXT,
			name_soft TEXT,
			version TEXT,
			licence TEXT,
			formart TEXT,
			description TEXT,
			orderbump TEXT,
			upsell TEXT,
			relation_products JSONB DEFAULT '[]'::jsonb,
			pinions JSONB DEFAULT '[]'::jsonb,
			questions JSONB DEFAULT '[]'::jsonb,
			active BOOLEAN DEFAULT TRUE,
			email_message TEXT,
			created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
		);
	`);

	// Alterações incrementais na tabela de produtos
	await pool.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL;`);
	await pool.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS system_type TEXT;`);
	await pool.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS external_checkout_url TEXT;`);
	await pool.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS relevance_order INTEGER DEFAULT 0;`);

	// 4. Tabela de Pagamentos
	await pool.query(`
		CREATE TABLE IF NOT EXISTS payments (
			id SERIAL PRIMARY KEY,
			payment_id TEXT UNIQUE,
			amount INTEGER NOT NULL,
			description TEXT,
			status TEXT NOT NULL DEFAULT 'pending',
			target_url TEXT NOT NULL,
			access_token TEXT UNIQUE NOT NULL,
			email TEXT,
			access_password TEXT,
			product_url TEXT,
			created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
			paid_at TIMESTAMP
		);
	`);

	// Alterações incrementais na tabela de pagamentos
	await pool.query(`ALTER TABLE payments ADD COLUMN IF NOT EXISTS email TEXT;`);
	await pool.query(`ALTER TABLE payments ADD COLUMN IF NOT EXISTS access_password TEXT;`);
	await pool.query(`ALTER TABLE payments ADD COLUMN IF NOT EXISTS product_url TEXT;`);
	await pool.query(`ALTER TABLE payments ADD COLUMN IF NOT EXISTS whatsapp TEXT;`);
	await pool.query(`ALTER TABLE payments ADD COLUMN IF NOT EXISTS product_name TEXT;`);
	await pool.query(`ALTER TABLE payments ADD COLUMN IF NOT EXISTS payment_method TEXT;`);
	await pool.query(`ALTER TABLE payments ADD COLUMN IF NOT EXISTS store_slug TEXT;`);
	await pool.query(`ALTER TABLE payments ADD COLUMN IF NOT EXISTS ip_address TEXT;`);
	await pool.query(`ALTER TABLE payments ADD COLUMN IF NOT EXISTS product_id TEXT;`);

	// Índices úteis
	await pool.query(`CREATE INDEX IF NOT EXISTS idx_payments_status_created ON payments (status, created_at DESC);`);
	await pool.query(`CREATE INDEX IF NOT EXISTS idx_payments_store ON payments (store_slug);`);
	// Alterações incrementais na tabela de lojas
	await pool.query(`ALTER TABLE stores ADD COLUMN IF NOT EXISTS resend_api_key TEXT;`);
	await pool.query(`ALTER TABLE stores ADD COLUMN IF NOT EXISTS resend_from TEXT;`);
	await pool.query(`ALTER TABLE stores ADD COLUMN IF NOT EXISTS banner_product_id TEXT;`);
	await pool.query(`ALTER TABLE stores ADD COLUMN IF NOT EXISTS banner_background_image TEXT;`);
	await pool.query(`ALTER TABLE stores ADD COLUMN IF NOT EXISTS banner_title TEXT;`);
	await pool.query(`ALTER TABLE stores ADD COLUMN IF NOT EXISTS banner_subtitle TEXT;`);
	await pool.query(`ALTER TABLE stores ADD COLUMN IF NOT EXISTS banner_timer_hours INTEGER DEFAULT 8;`);
	await pool.query(`ALTER TABLE stores ADD COLUMN IF NOT EXISTS mp_public_key TEXT;`);

	// Clientes (antigas lojas) — login, comissão e dados de recebimento
	await pool.query(`ALTER TABLE stores ADD COLUMN IF NOT EXISTS email TEXT;`);
	await pool.query(`ALTER TABLE stores ADD COLUMN IF NOT EXISTS password_hash TEXT;`);
	await pool.query(`ALTER TABLE stores ADD COLUMN IF NOT EXISTS commission_rate NUMERIC DEFAULT 20;`);
	await pool.query(`ALTER TABLE stores ADD COLUMN IF NOT EXISTS phone TEXT;`);
	await pool.query(`ALTER TABLE stores ADD COLUMN IF NOT EXISTS pix_key TEXT;`);
	await pool.query(`ALTER TABLE stores ADD COLUMN IF NOT EXISTS active BOOLEAN DEFAULT TRUE;`);
	await pool.query(`ALTER TABLE stores ADD COLUMN IF NOT EXISTS balance_cents INTEGER DEFAULT 0;`);
	await pool.query(`ALTER TABLE stores ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP;`);
	await pool.query(`CREATE INDEX IF NOT EXISTS idx_stores_email ON stores (LOWER(email));`);

	// Comissões geradas por vendas atribuídas a cada cliente
	await pool.query(`
		CREATE TABLE IF NOT EXISTS client_commissions (
			id SERIAL PRIMARY KEY,
			store_slug TEXT NOT NULL,
			payment_id TEXT UNIQUE,
			sale_cents INTEGER NOT NULL DEFAULT 0,
			rate NUMERIC NOT NULL DEFAULT 20,
			commission_cents INTEGER NOT NULL DEFAULT 0,
			description TEXT,
			created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
		);
	`);
	await pool.query(`CREATE INDEX IF NOT EXISTS idx_client_commissions_slug ON client_commissions (store_slug, created_at DESC);`);

	// Solicitações de saque dos clientes
	await pool.query(`
		CREATE TABLE IF NOT EXISTS client_withdrawals (
			id SERIAL PRIMARY KEY,
			store_slug TEXT NOT NULL,
			amount_cents INTEGER NOT NULL,
			pix_key TEXT,
			status TEXT NOT NULL DEFAULT 'pending', -- pending, approved, paid, rejected
			admin_note TEXT,
			requested_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
			processed_at TIMESTAMP
		);
	`);
	await pool.query(`CREATE INDEX IF NOT EXISTS idx_client_withdrawals_slug ON client_withdrawals (store_slug, requested_at DESC);`);
	await pool.query(`CREATE INDEX IF NOT EXISTS idx_client_withdrawals_status ON client_withdrawals (status, requested_at DESC);`);

	// Favoritos dos clientes
	await pool.query(`
		CREATE TABLE IF NOT EXISTS client_favorites (
			id SERIAL PRIMARY KEY,
			store_slug TEXT NOT NULL,
			product_id TEXT NOT NULL,
			created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
			UNIQUE(store_slug, product_id)
		);
	`);
	await pool.query(`CREATE INDEX IF NOT EXISTS idx_client_favorites_slug ON client_favorites (store_slug);`);

	// 5. Tabela de logs de tracking dos clientes
	await pool.query(`
		CREATE TABLE IF NOT EXISTS customer_logs (
			id SERIAL PRIMARY KEY,
			session_id TEXT,
			product_id TEXT,
			product_name TEXT,
			store_slug TEXT,
			event_type TEXT, -- 'visited', 'clicked_checkout', 'form_submitted', 'paid'
			email TEXT,
			whatsapp TEXT,
			created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
		);
	`);
	await pool.query(`CREATE INDEX IF NOT EXISTS idx_customer_logs_session ON customer_logs (session_id);`);
	await pool.query(`CREATE INDEX IF NOT EXISTS idx_customer_logs_created ON customer_logs (created_at DESC);`);
	await pool.query(`ALTER TABLE customer_logs ADD COLUMN IF NOT EXISTS ip_address TEXT;`);
	await pool.query(`ALTER TABLE customer_logs ADD COLUMN IF NOT EXISTS device TEXT;`);
	await pool.query(`ALTER TABLE payments ADD COLUMN IF NOT EXISTS device TEXT;`);
	await pool.query(`ALTER TABLE payments ADD COLUMN IF NOT EXISTS discount_cents INTEGER DEFAULT 0;`);
	await pool.query(`ALTER TABLE payments ADD COLUMN IF NOT EXISTS customer_name TEXT;`);
	await pool.query(`ALTER TABLE payments ADD COLUMN IF NOT EXISTS preference_id TEXT;`);

	// 5.5 Tabela de Banners rotativos da home (somente imagens + ordem)
	await pool.query(`
		CREATE TABLE IF NOT EXISTS banners (
			id SERIAL PRIMARY KEY,
			image_url TEXT NOT NULL,
			link_url TEXT,
			sort_order INTEGER NOT NULL DEFAULT 0,
			active BOOLEAN DEFAULT TRUE,
			created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
		);
	`);
	await pool.query(`CREATE INDEX IF NOT EXISTS idx_banners_order ON banners (sort_order ASC, id ASC);`);

	// CPF opcional na tabela de clientes
	await pool.query(`ALTER TABLE stores ADD COLUMN IF NOT EXISTS cpf TEXT;`);
	await pool.query(`ALTER TABLE stores ADD COLUMN IF NOT EXISTS is_platform BOOLEAN NOT NULL DEFAULT FALSE;`);

	// Migração: a antiga loja "teclivre" vira a loja da plataforma ("compraslivre").
	// Sem subdomínios: clientes são identificados por link de afiliado (/r/<slug>).
	await pool.query(`
		UPDATE stores
		SET slug = 'compraslivre',
			name = CASE WHEN LOWER(name) IN ('teclivre', 'tec livre') THEN 'Compras Livre Tec' ELSE name END,
			email = NULL,
			password_hash = NULL,
			commission_rate = 0,
			is_platform = TRUE,
			active = TRUE,
			updated_at = CURRENT_TIMESTAMP
		WHERE slug = 'teclivre'
		  AND NOT EXISTS (SELECT 1 FROM stores WHERE slug = 'compraslivre')
	`);
	await pool.query(`UPDATE payments SET store_slug = 'compraslivre' WHERE store_slug = 'teclivre'`);
	await pool.query(`UPDATE customer_logs SET store_slug = 'compraslivre' WHERE store_slug = 'teclivre'`);
	await pool.query(`UPDATE client_commissions SET store_slug = 'compraslivre' WHERE store_slug = 'teclivre'`);
	await pool.query(`UPDATE client_withdrawals SET store_slug = 'compraslivre' WHERE store_slug = 'teclivre'`);
	await pool.query(`UPDATE client_favorites SET store_slug = 'compraslivre' WHERE store_slug = 'teclivre'`);
	await pool.query(`UPDATE users SET store_slug = 'compraslivre' WHERE store_slug = 'teclivre'`);
	await pool.query(`
		UPDATE stores
		SET is_platform = TRUE, email = NULL, password_hash = NULL, commission_rate = 0, active = TRUE,
			updated_at = CURRENT_TIMESTAMP
		WHERE slug = 'compraslivre'
		  AND (COALESCE(is_platform, FALSE) = FALSE OR email IS NOT NULL OR password_hash IS NOT NULL OR COALESCE(commission_rate, 0) <> 0)
	`);
	// A loja da plataforma não é cliente: não acumula comissão/saques/favoritos
	await pool.query(`DELETE FROM client_commissions WHERE store_slug = 'compraslivre'`);
	await pool.query(`DELETE FROM client_withdrawals WHERE store_slug = 'compraslivre'`);
	await pool.query(`DELETE FROM client_favorites WHERE store_slug = 'compraslivre'`);


	// --- SEED DE DADOS INICIAIS ---

	// Se não existirem categorias, insere as categorias padrão
	const { rows: catCountRows } = await pool.query('SELECT count(*) FROM categories');
	if (parseInt(catCountRows[0].count) === 0) {
		console.log('Sem categorias no banco. Criando categorias padrão...');
		const defaultCats = [
			'Engenharia e Arquitetura',
			'Design e Edição',
			'Escritório',
			'Marcenaria',
			'Eletronica'
		];
		for (const catName of defaultCats) {
			await pool.query('INSERT INTO categories (name) VALUES ($1) ON CONFLICT (name) DO NOTHING', [catName]);
		}
	}

	// Se não existirem lojas, insere a loja padrão do .env
	const { rows: storeRows } = await pool.query('SELECT count(*) FROM stores');
	if (parseInt(storeRows[0].count) === 0) {
		console.log('Sem lojas no banco. Criando loja padrão: compraslivre');
		await pool.query(
			`INSERT INTO stores (slug, name, mp_access_token, resend_api_key, resend_from, is_platform, commission_rate, active)
			 VALUES ($1, $2, $3, $4, $5, TRUE, 0, TRUE)`,
			[
				'compraslivre',
				'Compras Livre Tec',
				process.env.MP_ACCESS_TOKEN || 'TEST-XXXXXXXXXX',
				process.env.RESEND_API_KEY || '',
				process.env.RESEND_FROM || ''
			]
		);
	}

	// Se não existirem usuários, insere o administrador do .env
	const { rows: userRows } = await pool.query('SELECT count(*) FROM users');
	if (parseInt(userRows[0].count) === 0 && process.env.ADMIN_LOGIN && process.env.ADMIN_PASS) {
		console.log('Sem usuários no banco. Criando administrador padrão.');
		await pool.query(
			`INSERT INTO users (email, password, role)
			 VALUES ($1, $2, $3)`,
			[process.env.ADMIN_LOGIN, process.env.ADMIN_PASS, 'admin']
		);
	}

	// Se não existirem produtos, migrar automaticamente de products.json
	const { rows: productRows } = await pool.query('SELECT count(*) FROM products');
	if (parseInt(productRows[0].count) === 0) {
		console.log('Sem produtos no banco de dados. Iniciando migração do products.json...');
		try {
			if (fs.existsSync('./products.json')) {
				const rawProducts = JSON.parse(fs.readFileSync('./products.json', 'utf8'));
				for (const p of rawProducts) {
					await pool.query(
						`INSERT INTO products (
							id, name, price_before, price, price_upsell, url_produto, tutorial_video, more_info,
							image, thumbs, development, name_soft, version, licence, formart, description,
							orderbump, upsell, relation_products, pinions, questions, active, email_message
						) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23)
						ON CONFLICT (id) DO NOTHING`,
						[
							p.id,
							p.name || '',
							Number(p.priceBefore) || 0,
							Number(p.price) || 0,
							p.priceUpsell ? Number(p.priceUpsell) : null,
							p.urlProduto || '',
							p.tutorialVideo || '',
							p.moreInfo || '',
							p.image || '',
							JSON.stringify(p.thumbs || []),
							p.development || '',
							p.nameSoft || '',
							p.version || '',
							p.licence || '',
							p.formart || '',
							p.description || '',
							p.orderbump || '',
							p.upsell || '',
							JSON.stringify(p.relationProducts || []),
							JSON.stringify(p.pinions || []),
							JSON.stringify(p.questions || []),
							p.active !== false,
							p.emailMessage || ''
						]
					);
				}
				console.log(`Migração concluída com sucesso! ${rawProducts.length} produtos migrados.`);
			}
		} catch (e) {
			console.error('Falha ao migrar products.json para Postgres:', e);
		}
	}

	// --- CLIENTES: migração das antigas lojas para clientes ---
	// Herda o e-mail do subadmin vinculado (quando existir) e define a senha inicial padrão.
	await pool.query(`
		UPDATE stores s SET email = COALESCE(
			NULLIF(s.email, ''),
			(SELECT u.email FROM users u WHERE u.store_slug = s.slug ORDER BY u.id ASC LIMIT 1),
			s.slug || '@compraslivre.tec'
		) WHERE COALESCE(s.is_platform, FALSE) = FALSE AND (s.email IS NULL OR s.email = '');
	`);
	await pool.query(`UPDATE stores SET commission_rate = 20 WHERE COALESCE(is_platform, FALSE) = FALSE AND commission_rate IS NULL;`);
	await pool.query(`UPDATE stores SET active = TRUE WHERE active IS NULL;`);
	const defaultClientHash = hashPassword('Mudar@123');
	await pool.query(`UPDATE stores SET password_hash = $1 WHERE COALESCE(is_platform, FALSE) = FALSE AND (password_hash IS NULL OR password_hash = '')`, [defaultClientHash]);
}

// Função para enviar e-mail de entrega através do Resend
async function sendPurchaseEmail(email, purchasedProducts, store) {
	const resendKey = (store && store.resend_api_key) || process.env.RESEND_API_KEY;
	const resendFrom = (store && store.resend_from) || process.env.RESEND_FROM;

	if (!resendKey || !resendFrom) {
		console.warn('Resend API Key ou From não configurados para a loja/global. Ignorando envio de e-mail.');
		return;
	}

	try {
		let emailContent = '';
		for (const product of purchasedProducts) {
			const msg = product.emailMessage || product.moreInfo || 'Obrigado por comprar conosco! Seu produto foi liberado.';
			emailContent += `
				<div style="margin-bottom: 30px; border-bottom: 1px solid #e2e8f0; padding-bottom: 20px;">
					<h3 style="color: #2563eb; font-size: 18px; margin-top: 0;">${product.name}</h3>
					<div style="white-space: pre-wrap; font-size: 15px; line-height: 1.6; color: #334155; margin-bottom: 15px;">${msg}</div>
					${product.tutorialVideo ? `<p style="margin-top: 15px;"><a href="${product.tutorialVideo}" style="display: inline-block; padding: 10px 20px; background-color: #2563eb; color: #ffffff; text-decoration: none; border-radius: 6px; font-weight: bold; font-size: 14px;">Assistir Vídeo Tutorial</a></p>` : ''}
				</div>
			`;
		}

		const html = `
			<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; color: #1e293b; border: 1px solid #e2e8f0; border-radius: 8px;">
				<h2 style="color: #0f172a; font-size: 22px; border-bottom: 2px solid #2563eb; padding-bottom: 10px; margin-top: 0;">Sua compra foi aprovada! 🎉</h2>
				<p style="font-size: 16px; line-height: 1.5; color: #475569;">Olá! Obrigado por comprar na ${(store && store.name) || 'nossa loja'}.</p>
				<p style="font-size: 16px; line-height: 1.5; color: #475569;">Aqui estão as instruções de acesso para o seu produto:</p>
				<div style="margin-top: 25px;">
					${emailContent}
				</div>
				<p style="margin-top: 30px; font-size: 13px; color: #64748b; border-top: 1px solid #e2e8f0; padding-top: 15px;">
					Se você tiver qualquer dúvida ou precisar de ajuda com a instalação, responda a este e-mail. Nossa equipe está à disposição.
				</p>
			</div>
		`;

		const subject = purchasedProducts.length === 1
			? `Seu acesso ao produto foi liberado: ${purchasedProducts[0].name}`
			: `Seus acessos aos produtos foram liberados!`;

		console.log(`Disparando e-mail de compra para ${email} via Resend...`);
		const response = await fetch('https://api.resend.com/emails', {
			method: 'POST',
			headers: {
				'Authorization': `Bearer ${resendKey}`,
				'Content-Type': 'application/json'
			},
			body: JSON.stringify({
				from: resendFrom,
				to: [email],
				subject: subject,
				html: html
			})
		});

		const data = await response.json();
		if (response.ok) {
			console.log('E-mail enviado com sucesso via Resend:', data);
		} else {
			console.error('Falha no envio de e-mail pelo Resend:', data);
		}
	} catch (error) {
		console.error('Erro na requisição para o Resend:', error.message || error);
	}
}

// Credita a comissão do cliente (antiga loja) quando uma venda é aprovada.
// Idempotente por payment_id: webhook/poller podem chamar mais de uma vez.
async function creditClientCommission(paymentId, payment) {
	try {
		const slug = payment && payment.store_slug;
		if (!slug) return null;

		const { rows } = await pool.query(
			'SELECT slug, name, email, commission_rate FROM stores WHERE slug = $1',
			[slug]
		);
		if (rows.length === 0) return null;

		const store = rows[0];
		const rate = Number(store.commission_rate);
		if (!rate || rate <= 0) return null;

		let saleCents = Number(payment.amount) || 0;
		if ((payment.payment_method || '') === 'pix') {
			saleCents -= Number(payment.discount_cents) || 0;
		}
		if (saleCents < 0) saleCents = 0;

		const commissionCents = Math.round(saleCents * rate / 100);

		const { rows: inserted } = await pool.query(
			`INSERT INTO client_commissions (store_slug, payment_id, sale_cents, rate, commission_cents, description)
			 VALUES ($1, $2, $3, $4, $5, $6)
			 ON CONFLICT (payment_id) DO NOTHING
			 RETURNING *`,
			[slug, paymentId, saleCents, rate, commissionCents, payment.product_name || payment.description || null]
		);

		// Já existia: não soma novamente
		if (inserted.length === 0) return null;

		await pool.query(
			`UPDATE stores SET balance_cents = COALESCE(balance_cents, 0) + $1, updated_at = CURRENT_TIMESTAMP WHERE slug = $2`,
			[commissionCents, slug]
		);

		return { store, rate, saleCents, commissionCents };
	} catch (err) {
		console.error('Erro ao creditar comissão do cliente:', err.message || err);
		return null;
	}
}

async function notifySaleTelegram(payment, commissionInfo) {
	try {
		let saleCents = Number(payment.amount) || 0;
		if ((payment.payment_method || '') === 'pix') {
			saleCents -= Number(payment.discount_cents) || 0;
		}
		if (saleCents < 0) saleCents = 0;

		const methodLabel = (payment.payment_method || '') === 'pix' ? 'Pix' : 'Cartão';
		const clientLabel = commissionInfo
			? commissionInfo.store.name
			: (payment.store_slug || 'Loja principal');

		const lines = [
			'💰 <b>Nova venda aprovada!</b>',
			'',
			`📦 Produto: ${escapeTelegram(payment.product_name || payment.description || 'Produto')}`,
			`💵 Valor: ${formatBRL(saleCents)}`,
			`🏪 Cliente: ${escapeTelegram(clientLabel)}`,
			`💳 Pagamento: ${methodLabel}`,
			`👤 Comprador: ${escapeTelegram(payment.email || 'não informado')}`
		];

		if (commissionInfo) {
			lines.push(`🤝 Comissão (${commissionInfo.rate}%): ${formatBRL(commissionInfo.commissionCents)}`);
		}

		await sendTelegramMessage(lines.join('\n'));
	} catch (err) {
		console.error('Erro ao notificar venda no Telegram:', err.message || err);
	}
}

// Helper para processar aprovação de pagamento e enviar para Google Forms e Resend
async function handlePaymentApproved(paymentId) {
	try {
		const { rows: checkRows } = await pool.query(`SELECT status, email, whatsapp, product_name, product_id, description, store_slug, ip_address, device, amount, payment_method, discount_cents FROM payments WHERE payment_id=$1`, [paymentId]);

		if (checkRows.length > 0 && checkRows[0].status !== 'paid') {
			await pool.query(
				`UPDATE payments SET status='paid', paid_at=CURRENT_TIMESTAMP WHERE payment_id=$1`,
				[paymentId]
			);

			const emailEnvio = checkRows[0].email;
			const whatsappEnvio = checkRows[0].whatsapp;
			const productEnvio = checkRows[0].product_name;
			const productIdEnvio = checkRows[0].product_id;
			const descriptionEnvio = checkRows[0].description;
			const storeSlugEnvio = checkRows[0].store_slug;
			const ipEnvio = checkRows[0].ip_address;
			const deviceEnvio = checkRows[0].device;

			// Registrar evento 'paid' no log de tracking
			await pool.query(
				`INSERT INTO customer_logs (product_name, store_slug, event_type, email, whatsapp, ip_address, device)
				 VALUES ($1, $2, 'paid', $3, $4, $5, $6)`,
				[productEnvio, storeSlugEnvio, emailEnvio || null, whatsappEnvio || null, ipEnvio || null, deviceEnvio || null]
			).catch(e => console.error('Erro ao registrar log de compra concluida:', e));

			// Comissão do cliente responsável pela venda + notificação no Telegram
			const commissionInfo = await creditClientCommission(paymentId, checkRows[0]);
			await notifySaleTelegram(checkRows[0], commissionInfo);

			// Disparar requisição para Google Forms

			if (emailEnvio && productEnvio) {
				console.log('Enviando dados para o Google Forms...', { emailEnvio, productEnvio });
				await fetch('https://docs.google.com/forms/u/0/d/e/1FAIpQLScW7nUlq-amwL32xcaGDLc8ditu0VjFCTFzyLsVUoGeMWkjgQ/formResponse', {
					method: 'POST',
					headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
					body: `entry.306960676=${encodeURIComponent(emailEnvio)}&entry.2038387658=${encodeURIComponent(productEnvio)}`
				}).catch(e => console.error('Erro no fetch do forms:', e));
				console.log('Enviado com sucesso para Google Forms!');
			}

			// Disparar envio do e-mail de entrega via Resend
			if (emailEnvio) {
				const activeProducts = await getActiveProducts();
				let purchasedProducts = [];

				if (productIdEnvio) {
					const exactProduct = activeProducts.find(p => p.id === productIdEnvio);
					if (exactProduct) {
						purchasedProducts = [exactProduct];
					}
				}

				// Fallback apenas se não encontrou pelo ID exato
				if (purchasedProducts.length === 0) {
					purchasedProducts = activeProducts.filter(p => {
						if (p.name === productEnvio) return true;
						if (descriptionEnvio && descriptionEnvio.includes(p.name)) return true;
						return false;
					});
				}

				if (purchasedProducts.length > 0) {
					let store = null;
					if (storeSlugEnvio) {
						const { rows: storeRows } = await pool.query('SELECT name, resend_api_key, resend_from FROM stores WHERE slug = $1', [storeSlugEnvio]);
						if (storeRows.length > 0) {
							store = storeRows[0];
						}
					}
					sendPurchaseEmail(emailEnvio, purchasedProducts, store).catch(e => console.error('Erro ao enviar e-mail de compra:', e));
				}
			}

			return true;
		}
		return false;
	} catch (err) {
		console.error('Erro em handlePaymentApproved:', err);
		return false;
	}
}

// Poller de pagamentos pendentes (reduz latência se webhook atrasar)
function startPendingPoller() {
	const enabled = String(process.env.POLLER_ENABLED || 'true').toLowerCase() === 'true';
	if (!enabled) {
		console.log('Pending poller desativado (POLLER_ENABLED=false)');
		return;
	}
	const intervalMs = Number(process.env.POLLER_INTERVAL_MS || 15000);
	const lookbackMin = Number(process.env.POLLER_LOOKBACK_MIN || 60);
	const batchSize = Number(process.env.POLLER_BATCH || 25);

	async function tick() {
		try {
			// Busca pendentes recentes
			const { rows } = await pool.query(
				`SELECT payment_id, payment_method, store_slug FROM payments
				  WHERE status='pending' AND created_at >= NOW() - INTERVAL '${lookbackMin} minutes'
				  ORDER BY created_at DESC
				  LIMIT $1`,
				[batchSize]
			);
			if (!rows || rows.length === 0) return;

			for (const r of rows) {
				const pid = r.payment_id ? String(r.payment_id) : null;
				const method = r.payment_method;

				if (!pid) continue;

				// Se o método for cartão ou o ID não for numérico (Mercado Pago), ignora
				if (method === 'credit_card' || method === 'card' || !pid || !/^\d+$/.test(pid)) {
					continue;
				}

				try {
					// Todos os recebimentos vão para o token do dono da plataforma
					const paymentClient = getPaymentInstance(process.env.MP_ACCESS_TOKEN);
					const details = await withTimeout(
						paymentClient.get({ id: pid }),
						Number(process.env.MP_GET_TIMEOUT_MS || 10000),
						'paymentClient.get'
					);
					const status = (details && details.status) || (details.body && details.body.status);
					if (status === 'approved') {
						const wasApproved = await handlePaymentApproved(pid);
						if (wasApproved) {
							console.log('Poller: pagamento aprovado', { payment_id: pid });
						}
					}
				} catch (e) {
					// Silencia erros pontuais para não interromper o loop
				}
			}
		} catch (err) {
			console.error('Erro no poller de pendentes:', err.message || err);
		}
	}

	setInterval(tick, intervalMs);
	console.log(`Pending poller iniciado (intervalo ${intervalMs}ms, lookback ${lookbackMin}min, batch ${batchSize})`);
}
startPendingPoller();
// Mercado Pago SDK Dinâmico por Tenant
function getPaymentInstance(accessToken) {
	const tokenToUse = accessToken || process.env.MP_ACCESS_TOKEN || 'TEST-XXXXXXXXXX';
	const client = new MercadoPagoConfig({ accessToken: tokenToUse });
	return new Payment(client);
}

// Base pública para back_urls/webhooks do Mercado Pago.
// A loja atende vários domínios, então prioriza o host da requisição (quando é um domínio real).
function getPublicBase(req) {
	const envBase = String(process.env.BASE_URL_PUBLICA || '').trim().replace(/\/+$/, '');
	const host = (req && req.get) ? String(req.get('host') || '').trim() : '';
	const isLocalOrIp = !host ||
		host.startsWith('localhost') ||
		host.startsWith('127.') ||
		host.startsWith('0.0.0.0') ||
		/^\d{1,3}(\.\d{1,3}){3}(:\d+)?$/.test(host);
	if (!isLocalOrIp) {
		const proto = (req && req.protocol) ? req.protocol : 'https';
		return `${proto}://${host}`;
	}
	return envBase;
}

// Util: gera token curto para acesso
function generateAccessToken() {
	return crypto.randomBytes(12).toString('hex');
}

function generatePassword() {
	return crypto.randomBytes(6).toString('base64').replace(/[^a-zA-Z0-9]/g, '').slice(0, 10);
}

// Auxiliar para detectar bandeira do cartão para o Mercado Pago
function getCardBrand(cardNumber) {
	const clean = cardNumber.replace(/\D/g, '');
	if (/^4/.test(clean)) {
		if (/^(401178|401179|431274|438935|451416|457393|457631|457632)/.test(clean)) {
			return 'elo';
		}
		return 'visa';
	}
	if (/^5[1-5]/.test(clean) || /^222[1-9]/.test(clean) || /^22[3-9]/.test(clean) || /^2[3-6]/.test(clean) || /^27[0-1]/.test(clean) || /^2720/.test(clean)) {
		if (/^(506699|5067|5090|504175)/.test(clean)) {
			return 'elo';
		}
		return 'master';
	}
	if (/^3[47]/.test(clean)) {
		return 'amex';
	}
	if (/^(606282|3841)/.test(clean)) {
		return 'hipercard';
	}
	if (/^(506699|5090|504175|636368|636297|5067|4576|4011|438935|457631|457632|431274|627780)/.test(clean)) {
		return 'elo';
	}
	if (/^3(?:0[0-5]|[68])/.test(clean)) {
		return 'diners';
	}
	return 'visa'; // fallback
}

async function withTimeout(promise, ms, contextLabel) {
	let timer;
	try {
		return await Promise.race([
			promise,
			new Promise((_, reject) => {
				timer = setTimeout(() => {
					const err = new Error(`Timeout após ${ms}ms`);
					err.code = 'ETIMEDOUT';
					err.context = contextLabel;
					reject(err);
				}, ms);
			})
		]);
	} finally {
		if (timer) clearTimeout(timer);
	}
}
// Checagem básica de configuração
if (!process.env.MP_ACCESS_TOKEN) {
	console.error('MP_ACCESS_TOKEN ausente. Defina no arquivo .env');
} else {
	const token = process.env.MP_ACCESS_TOKEN;
	const tokenType = token.startsWith('TEST-') ? 'TEST' : (token.startsWith('APP_USR-') ? 'LIVE' : 'DESCONHECIDO');
	console.log(`Mercado Pago token detectado: ${tokenType}`);
}

// Config pública para o frontend (defaults controlados pelo backend)
app.get('/config', (req, res) => {
	return res.json({
		defaultAmount: process.env.DEFAULT_AMOUNT ? Number(process.env.DEFAULT_AMOUNT) : 10.0,
		defaultDescription: process.env.DEFAULT_DESCRIPTION || 'Acesso PIX',
		baseUrlPublica: process.env.BASE_URL_PUBLICA || '',
		version: 'mvp-frontend-1'
	});
});

// Home - vitrine da loja
app.get('/', async (req, res) => {
	try {
		const [activeProducts, categories, banners] = await Promise.all([
			getActiveProducts(),
			getAllCategories(),
			getActiveBanners()
		]);

		// Contagem de produtos ativos por categoria (para os cards de categoria)
		const countByCategory = activeProducts.reduce((acc, p) => {
			if (p.categoryId) acc[p.categoryId] = (acc[p.categoryId] || 0) + 1;
			return acc;
		}, {});
		const categoriesWithCount = categories.map(c => ({
			...c,
			count: countByCategory[c.id] || 0
		}));

		// Produtos em oferta (com preço "de/por") ordenados pelo maior desconto
		const deals = activeProducts
			.filter(p => Number(p.priceBefore) > Number(p.price))
			.sort((a, b) => (1 - a.price / a.priceBefore) - (1 - b.price / b.priceBefore))
			.reverse();

		res.render('home', {
			products: activeProducts,
			categories: categoriesWithCount,
			deals,
			banners
		});
	} catch (e) {
		console.error('Erro ao carregar a home:', e);
		res.status(500).send('Erro ao carregar a loja.');
	}
});

// Página de todos os produtos
app.get('/produtos', async (req, res) => {
	try {
		const { q, category, system } = req.query;
		let queryText = `
			SELECT p.*, c.name as category_name 
			FROM products p
			LEFT JOIN categories c ON p.category_id = c.id
			WHERE p.active = true
		`;
		const queryParams = [];

		if (q && q.trim()) {
			queryParams.push(`%${q.trim()}%`);
			queryText += ` AND (p.name ILIKE $${queryParams.length} OR p.description ILIKE $${queryParams.length} OR p.name_soft ILIKE $${queryParams.length} OR p.development ILIKE $${queryParams.length})`;
		}

		if (category) {
			queryParams.push(parseInt(category));
			queryText += ` AND p.category_id = $${queryParams.length}`;
		}

		if (system) {
			if (system === 'Windows') {
				queryText += ` AND (p.system_type = 'Windows' OR p.system_type = 'Ambos')`;
			} else if (system === 'Mac') {
				queryText += ` AND (p.system_type = 'Mac' OR p.system_type = 'Ambos')`;
			}
		}

		queryText += ` ORDER BY p.relevance_order DESC, p.id ASC`;

		const { rows } = await pool.query(queryText, queryParams);
		const products = rows.map(row => {
			const p = dbProductToJsProduct(row);
			if (p) p.categoryName = row.category_name || '';
			return p;
		});

		const categories = await getAllCategories();

		res.render('products_all', {
			products,
			categories,
			filters: { q: q || '', category: category || '', system: system || '' }
		});
	} catch (e) {
		console.error(e);
		res.status(500).send('Erro ao carregar catálogo de produtos.');
	}
});

// Termos de Uso
app.get('/termos', (req, res) => {
	res.render('termos');
});

// Política de Privacidade
app.get('/privacidade', (req, res) => {
	res.render('privacidade');
});

// Sobre nós
app.get('/sobre', (req, res) => {
	res.render('sobre');
});

// Área do cliente (em construção)
app.get('/minhas-compras', (req, res) => {
	res.render('minhas_compras');
});


// Admin - Login
app.get('/admin/login', (req, res) => {
	if (req.session && req.session.admin) {
		return res.redirect('/admin/produtos');
	}
	res.render('admin_login', { error: null });
});

app.post('/admin/login', async (req, res) => {
	const { email, password } = req.body;
	try {
		const { rows } = await pool.query('SELECT * FROM users WHERE email = $1', [email]);
		const user = rows[0];

		if (user && user.password === password) {
			req.session.admin = true;
			req.session.userId = user.id;
			req.session.userRole = user.role;
			req.session.userStoreSlug = user.store_slug;
			return res.redirect('/admin/produtos');
		}
		res.render('admin_login', { error: 'E-mail ou senha incorretos!', email });
	} catch (e) {
		console.error(e);
		res.render('admin_login', { error: 'Erro no servidor. Tente novamente.', email });
	}
});

app.get('/admin/logout', (req, res) => {
	req.session.destroy();
	res.redirect('/admin/login');
});

// ============================================================
// CLIENTES (antigas lojas) — administração, comissões e saques
// ============================================================

async function getClientSummary(slug) {
	const [commissionRes, withdrawalRes, salesRes, favoritesRes] = await Promise.all([
		pool.query(
			`SELECT COALESCE(SUM(commission_cents), 0)::bigint AS total, COUNT(*)::int AS count
			 FROM client_commissions WHERE store_slug = $1`,
			[slug]
		),
		pool.query(
			`SELECT COALESCE(SUM(amount_cents), 0)::bigint AS reserved,
			        COALESCE(SUM(CASE WHEN status = 'paid' THEN amount_cents ELSE 0 END), 0)::bigint AS paid,
			        COUNT(*) FILTER (WHERE status = 'pending')::int AS pending_count
			 FROM client_withdrawals
			 WHERE store_slug = $1 AND status IN ('pending', 'approved', 'paid')`,
			[slug]
		),
		pool.query(
			`SELECT COUNT(*) FILTER (WHERE status = 'paid')::int AS paid_count,
			        COALESCE(SUM(CASE WHEN status = 'paid' THEN amount ELSE 0 END), 0)::bigint AS revenue
			 FROM payments WHERE store_slug = $1`,
			[slug]
		),
		pool.query(`SELECT COUNT(*)::int AS count FROM client_favorites WHERE store_slug = $1`, [slug])
	]);

	const totalCommission = Number(commissionRes.rows[0].total) || 0;
	const reserved = Number(withdrawalRes.rows[0].reserved) || 0;

	return {
		totalCommission,
		commissionCount: Number(commissionRes.rows[0].count) || 0,
		reserved,
		paidWithdrawals: Number(withdrawalRes.rows[0].paid) || 0,
		pendingWithdrawals: Number(withdrawalRes.rows[0].pending_count) || 0,
		available: Math.max(0, totalCommission - reserved),
		salesCount: Number(salesRes.rows[0].paid_count) || 0,
		revenueCents: Number(salesRes.rows[0].revenue) || 0,
		favoritesCount: Number(favoritesRes.rows[0].count) || 0
	};
}

async function loadLoggedClient(req) {
	if (!req.session || !req.session.client || !req.session.client.slug) return null;
	const { rows } = await pool.query('SELECT * FROM stores WHERE slug = $1', [req.session.client.slug]);
	if (rows.length === 0 || rows[0].active === false || rows[0].is_platform === true) {
		req.session.client = null;
		return null;
	}
	return rows[0];
}

// ---------- Admin: clientes ----------
app.get('/admin/clientes', requireAuth, requireGlobalAdmin, async (req, res) => {
	try {
		const { rows: clientsRaw } = await pool.query(`
			SELECT s.*,
				(SELECT COUNT(*) FROM payments p WHERE p.store_slug = s.slug AND p.status = 'paid')::int AS sales_count,
				(SELECT COALESCE(SUM(p.amount), 0) FROM payments p WHERE p.store_slug = s.slug AND p.status = 'paid')::bigint AS sales_cents,
				(SELECT COALESCE(SUM(c.commission_cents), 0) FROM client_commissions c WHERE c.store_slug = s.slug)::bigint AS commission_cents,
				(SELECT COALESCE(SUM(w.amount_cents), 0) FROM client_withdrawals w WHERE w.store_slug = s.slug AND w.status IN ('pending','approved','paid'))::bigint AS reserved_cents,
				(SELECT COUNT(*) FROM client_withdrawals w WHERE w.store_slug = s.slug AND w.status = 'pending')::int AS pending_withdrawals
			FROM stores s
			WHERE COALESCE(s.is_platform, FALSE) = FALSE
			ORDER BY s.name ASC
		`);
		const clients = clientsRaw.map(c => ({ ...c, site_url: getReferralUrl(req, c.slug) }));

		const totals = clients.reduce((acc, c) => {
			acc.clients += 1;
			acc.sales += Number(c.sales_count) || 0;
			acc.salesCents += Number(c.sales_cents) || 0;
			acc.commissionCents += Number(c.commission_cents) || 0;
			acc.availableCents += Math.max(0, (Number(c.commission_cents) || 0) - (Number(c.reserved_cents) || 0));
			acc.pendingWithdrawals += Number(c.pending_withdrawals) || 0;
			return acc;
		}, { clients: 0, sales: 0, salesCents: 0, commissionCents: 0, availableCents: 0, pendingWithdrawals: 0 });

		res.render('admin_clients', {
			clients,
			totals,
			success: req.query.success || null,
			error: req.query.error || null
		});
	} catch (e) {
		console.error(e);
		res.status(500).send('Erro ao carregar clientes.');
	}
});

// Compatibilidade com o endereço antigo
app.get('/admin/lojas', requireAuth, requireGlobalAdmin, (req, res) => res.redirect('/admin/clientes'));

app.post('/admin/clientes', requireAuth, requireGlobalAdmin, upload.single('logoFile'), async (req, res) => {
	const { slug, name, email, phone, pix_key, commission_rate, password, logo_url, active } = req.body;
	const cleanSlug = String(slug || '').toLowerCase().trim();
	if (!cleanSlug || !/^[a-z0-9-]+$/.test(cleanSlug) || cleanSlug === 'compraslivre' || cleanSlug === 'teclivre') {
		return res.redirect('/admin/clientes?error=slug');
	}
	if (!name || !email) {
		return res.redirect('/admin/clientes?error=dados');
	}

	let finalLogoUrl = (logo_url || '').trim();
	if (req.file) finalLogoUrl = '/images/produtos/' + req.file.filename;

	try {
		const exists = await pool.query('SELECT id FROM stores WHERE slug = $1', [cleanSlug]);
		if (exists.rows.length > 0) {
			return res.redirect('/admin/clientes?error=slug-existe');
		}

		const rate = Number(String(commission_rate || '20').replace(',', '.')) || 20;
		const pass = (password && String(password).trim()) ? String(password).trim() : 'Mudar@123';

		await pool.query(
			`INSERT INTO stores (slug, name, email, password_hash, commission_rate, phone, pix_key, logo_url, mp_access_token, active)
			 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
			[
				cleanSlug,
				String(name).trim(),
				String(email).trim().toLowerCase(),
				hashPassword(pass),
				rate,
				phone ? String(phone).trim() : null,
				pix_key ? String(pix_key).trim() : null,
				finalLogoUrl || null,
				process.env.MP_ACCESS_TOKEN || 'TEST-XXXXXXXXXX',
				active === 'on' || active === 'true' || active === '1'
			]
		);
		res.redirect('/admin/clientes?success=1');
	} catch (e) {
		console.error(e);
		res.status(500).send('Erro ao cadastrar cliente.');
	}
});

app.post('/admin/clientes/editar', requireAuth, requireGlobalAdmin, upload.single('logoFile'), async (req, res) => {
	const { id, slug, name, email, phone, pix_key, commission_rate, password, logo_url, removeLogo, active } = req.body;
	const cleanSlug = String(slug || '').toLowerCase().trim();
	if (!id || !cleanSlug || !/^[a-z0-9-]+$/.test(cleanSlug)) {
		return res.redirect('/admin/clientes?error=slug');
	}

	try {
		const { rows: currentRows } = await pool.query('SELECT * FROM stores WHERE id = $1 AND COALESCE(is_platform, FALSE) = FALSE', [id]);
		if (currentRows.length === 0) return res.redirect('/admin/clientes?error=nao-encontrado');
		const current = currentRows[0];
		if (cleanSlug !== current.slug && (cleanSlug === 'compraslivre' || cleanSlug === 'teclivre')) {
			return res.redirect('/admin/clientes?error=slug');
		}

		const conflict = await pool.query('SELECT id FROM stores WHERE slug = $1 AND id <> $2', [cleanSlug, id]);
		if (conflict.rows.length > 0) {
			return res.redirect('/admin/clientes?error=slug-existe');
		}

		let finalLogoUrl = current.logo_url || '';
		if (removeLogo === 'true') {
			finalLogoUrl = '';
			if (current.logo_url) deleteLocalFile(current.logo_url);
		} else if (req.file) {
			finalLogoUrl = '/images/produtos/' + req.file.filename;
			if (current.logo_url) deleteLocalFile(current.logo_url);
		} else if (logo_url && String(logo_url).trim()) {
			finalLogoUrl = String(logo_url).trim();
		}

		const rate = Number(String(commission_rate || current.commission_rate || '20').replace(',', '.')) || 20;
		const isActive = active === 'on' || active === 'true' || active === '1';
		const newPassword = (password && String(password).trim()) ? hashPassword(String(password).trim()) : null;

		await pool.query(
			`UPDATE stores SET slug = $1, name = $2, email = $3, commission_rate = $4, phone = $5,
			        pix_key = $6, logo_url = $7, active = $8, updated_at = CURRENT_TIMESTAMP
			 WHERE id = $9`,
			[
				cleanSlug,
				String(name || '').trim(),
				String(email || '').trim().toLowerCase(),
				rate,
				phone ? String(phone).trim() : null,
				pix_key ? String(pix_key).trim() : null,
				finalLogoUrl || null,
				isActive,
				id
			]
		);

		if (newPassword) {
			await pool.query('UPDATE stores SET password_hash = $1 WHERE id = $2', [newPassword, id]);
		}

		// Se o slug (subdomínio) mudou, mantém histórico vinculado ao cliente
		if (cleanSlug !== current.slug) {
			await pool.query('UPDATE payments SET store_slug = $1 WHERE store_slug = $2', [cleanSlug, current.slug]);
			await pool.query('UPDATE customer_logs SET store_slug = $1 WHERE store_slug = $2', [cleanSlug, current.slug]);
			await pool.query('UPDATE client_commissions SET store_slug = $1 WHERE store_slug = $2', [cleanSlug, current.slug]);
			await pool.query('UPDATE client_withdrawals SET store_slug = $1 WHERE store_slug = $2', [cleanSlug, current.slug]);
			await pool.query('UPDATE client_favorites SET store_slug = $1 WHERE store_slug = $2', [cleanSlug, current.slug]);
			await pool.query('UPDATE users SET store_slug = $1 WHERE store_slug = $2', [cleanSlug, current.slug]);
		}

		res.redirect('/admin/clientes?success=2');
	} catch (e) {
		console.error(e);
		res.status(500).send('Erro ao editar cliente.');
	}
});

app.post('/admin/clientes/excluir/:id', requireAuth, requireGlobalAdmin, async (req, res) => {
	try {
		const { rows } = await pool.query('SELECT slug, logo_url FROM stores WHERE id = $1 AND COALESCE(is_platform, FALSE) = FALSE', [req.params.id]);
		if (rows.length === 0) return res.redirect('/admin/clientes');
		const client = rows[0];
		if (client.logo_url) deleteLocalFile(client.logo_url);

		await pool.query('DELETE FROM client_commissions WHERE store_slug = $1', [client.slug]);
		await pool.query('DELETE FROM client_withdrawals WHERE store_slug = $1', [client.slug]);
		await pool.query('DELETE FROM client_favorites WHERE store_slug = $1', [client.slug]);
		await pool.query('DELETE FROM stores WHERE id = $1', [req.params.id]);
		res.redirect('/admin/clientes?success=3');
	} catch (e) {
		console.error(e);
		res.status(500).send('Erro ao excluir cliente.');
	}
});

app.post('/admin/clientes/senha/:id', requireAuth, requireGlobalAdmin, async (req, res) => {
	try {
		await pool.query('UPDATE stores SET password_hash = $1 WHERE id = $2 AND COALESCE(is_platform, FALSE) = FALSE', [hashPassword('Mudar@123'), req.params.id]);
		res.redirect('/admin/clientes?success=senha');
	} catch (e) {
		console.error(e);
		res.status(500).send('Erro ao redefinir senha.');
	}
});

app.post('/admin/clientes/status/:id', requireAuth, requireGlobalAdmin, async (req, res) => {
	try {
		await pool.query('UPDATE stores SET active = NOT COALESCE(active, TRUE) WHERE id = $1 AND COALESCE(is_platform, FALSE) = FALSE', [req.params.id]);
		res.redirect('/admin/clientes?success=4');
	} catch (e) {
		console.error(e);
		res.status(500).send('Erro ao alterar status do cliente.');
	}
});

// ---------- Admin: saques ----------
app.get('/admin/saques', requireAuth, requireGlobalAdmin, async (req, res) => {
	try {
		const status = ['pending', 'approved', 'paid', 'rejected'].includes(req.query.status) ? req.query.status : '';
		const params = [];
		let where = '';
		if (status) {
			params.push(status);
			where = 'WHERE w.status = $1';
		}
		const { rows: withdrawals } = await pool.query(`
			SELECT w.*, s.name AS client_name, s.email AS client_email
			FROM client_withdrawals w
			LEFT JOIN stores s ON s.slug = w.store_slug
			${where}
			ORDER BY CASE WHEN w.status = 'pending' THEN 0 ELSE 1 END, w.requested_at DESC
			LIMIT 500
		`, params);

		const { rows: summaryRows } = await pool.query(`
			SELECT
				COUNT(*) FILTER (WHERE status = 'pending')::int AS pending_count,
				COALESCE(SUM(CASE WHEN status = 'pending' THEN amount_cents ELSE 0 END), 0)::bigint AS pending_cents,
				COUNT(*) FILTER (WHERE status = 'paid')::int AS paid_count,
				COALESCE(SUM(CASE WHEN status = 'paid' THEN amount_cents ELSE 0 END), 0)::bigint AS paid_cents
			FROM client_withdrawals
		`);

		res.render('admin_withdrawals', {
			withdrawals,
			summary: summaryRows[0],
			status,
			success: req.query.success || null
		});
	} catch (e) {
		console.error(e);
		res.status(500).send('Erro ao carregar saques.');
	}
});

app.post('/admin/saques/:id/aprovar', requireAuth, requireGlobalAdmin, async (req, res) => {
	try {
		await pool.query(
			`UPDATE client_withdrawals SET status = 'approved', processed_at = CURRENT_TIMESTAMP
			 WHERE id = $1 AND status = 'pending'`,
			[req.params.id]
		);
		res.redirect('/admin/saques?success=1');
	} catch (e) {
		console.error(e);
		res.status(500).send('Erro ao aprovar saque.');
	}
});

app.post('/admin/saques/:id/pagar', requireAuth, requireGlobalAdmin, async (req, res) => {
	try {
		await pool.query(
			`UPDATE client_withdrawals SET status = 'paid', processed_at = CURRENT_TIMESTAMP
			 WHERE id = $1 AND status IN ('pending', 'approved')`,
			[req.params.id]
		);
		res.redirect('/admin/saques?success=2');
	} catch (e) {
		console.error(e);
		res.status(500).send('Erro ao marcar saque como pago.');
	}
});

app.post('/admin/saques/:id/recusar', requireAuth, requireGlobalAdmin, async (req, res) => {
	try {
		const note = req.body && req.body.note ? String(req.body.note).trim() : null;
		await pool.query(
			`UPDATE client_withdrawals SET status = 'rejected', admin_note = $1, processed_at = CURRENT_TIMESTAMP
			 WHERE id = $2 AND status IN ('pending', 'approved')`,
			[note, req.params.id]
		);
		res.redirect('/admin/saques?success=3');
	} catch (e) {
		console.error(e);
		res.status(500).send('Erro ao recusar saque.');
	}
});

// ---------- Área do cliente ----------
app.get('/cliente/login', async (req, res) => {
	if (req.session && req.session.client) return res.redirect('/cliente');
	res.render('cliente_login', { error: null, store: req.store });
});

app.post('/cliente/login', async (req, res) => {
	const email = req.body && req.body.email ? String(req.body.email).trim() : '';
	const password = req.body && req.body.password ? String(req.body.password) : '';
	try {
		const { rows } = await pool.query('SELECT * FROM stores WHERE LOWER(email) = LOWER($1) AND COALESCE(is_platform, FALSE) = FALSE LIMIT 1', [email]);
		const client = rows[0];
		if (!client || client.active === false || !verifyPassword(password, client.password_hash)) {
			return res.status(401).render('cliente_login', { error: 'E-mail ou senha inválidos.', store: req.store });
		}
		req.session.client = {
			id: client.id,
			slug: client.slug,
			name: client.name,
			email: client.email
		};
		req.session.save(() => res.redirect('/cliente'));
	} catch (e) {
		console.error(e);
		res.status(500).render('cliente_login', { error: 'Erro ao entrar. Tente novamente.', store: req.store });
	}
});

app.get('/cliente/logout', (req, res) => {
	if (req.session) req.session.client = null;
	res.redirect('/cliente/login');
});

app.get('/cliente', requireClient, async (req, res) => {
	try {
		const client = await loadLoggedClient(req);
		if (!client) return res.redirect('/cliente/login');

		const [summary, recentSales, recentCommissions] = await Promise.all([
			getClientSummary(client.slug),
			pool.query(
				`SELECT id, product_name, amount, discount_cents, payment_method, status, created_at
				 FROM payments WHERE store_slug = $1 ORDER BY created_at DESC LIMIT 6`,
				[client.slug]
			),
			pool.query(
				`SELECT * FROM client_commissions WHERE store_slug = $1 ORDER BY created_at DESC LIMIT 6`,
				[client.slug]
			)
		]);

		res.render('cliente_dashboard', {
			cliente: client,
			summary,
			recentSales: recentSales.rows,
			recentCommissions: recentCommissions.rows,
			referralUrl: getReferralUrl(req, client.slug)
		});
	} catch (e) {
		console.error(e);
		res.status(500).send('Erro ao carregar a área do cliente.');
	}
});

app.get('/cliente/compras', requireClient, async (req, res) => {
	try {
		const client = await loadLoggedClient(req);
		if (!client) return res.redirect('/cliente/login');
		const { rows: purchases } = await pool.query(
			`SELECT id, product_name, amount, discount_cents, payment_method, status, email, created_at, paid_at
			 FROM payments WHERE store_slug = $1 ORDER BY created_at DESC LIMIT 200`,
			[client.slug]
		);
		res.render('cliente_compras', { cliente: client, purchases, summary: await getClientSummary(client.slug) });
	} catch (e) {
		console.error(e);
		res.status(500).send('Erro ao carregar compras.');
	}
});

app.get('/cliente/favoritos', requireClient, async (req, res) => {
	try {
		const client = await loadLoggedClient(req);
		if (!client) return res.redirect('/cliente/login');
		const { rows: favorites } = await pool.query(
			`SELECT p.id, p.name, p.price, p.price_before, p.image, p.licence, f.created_at AS favorited_at
			 FROM client_favorites f
			 JOIN products p ON p.id = f.product_id
			 WHERE f.store_slug = $1
			 ORDER BY f.created_at DESC`,
			[client.slug]
		);
		res.render('cliente_favoritos', { cliente: client, favorites });
	} catch (e) {
		console.error(e);
		res.status(500).send('Erro ao carregar favoritos.');
	}
});

app.post('/cliente/favoritos/:productId', requireClient, async (req, res) => {
	try {
		const client = await loadLoggedClient(req);
		if (!client) return res.redirect('/cliente/login');
		const productId = String(req.params.productId);
		const exists = await pool.query(
			'SELECT id FROM client_favorites WHERE store_slug = $1 AND product_id = $2',
			[client.slug, productId]
		);
		if (exists.rows.length > 0) {
			await pool.query('DELETE FROM client_favorites WHERE store_slug = $1 AND product_id = $2', [client.slug, productId]);
		} else {
			await pool.query(
				`INSERT INTO client_favorites (store_slug, product_id) VALUES ($1, $2)
				 ON CONFLICT (store_slug, product_id) DO NOTHING`,
				[client.slug, productId]
			);
		}
		const back = req.body && typeof req.body.redirect === 'string' && req.body.redirect.startsWith('/')
			? req.body.redirect
			: '/cliente/favoritos';
		res.redirect(back);
	} catch (e) {
		console.error(e);
		res.redirect('/cliente/favoritos');
	}
});

app.get('/cliente/indique', requireClient, async (req, res) => {
	try {
		const client = await loadLoggedClient(req);
		if (!client) return res.redirect('/cliente/login');
		res.render('cliente_indique', {
			cliente: client,
			summary: await getClientSummary(client.slug),
			referralUrl: getReferralUrl(req, client.slug)
		});
	} catch (e) {
		console.error(e);
		res.status(500).send('Erro ao carregar indicações.');
	}
});

app.get('/cliente/saldo', requireClient, async (req, res) => {
	try {
		const client = await loadLoggedClient(req);
		if (!client) return res.redirect('/cliente/login');

		const [summary, withdrawals, ledger] = await Promise.all([
			getClientSummary(client.slug),
			pool.query(
				`SELECT * FROM client_withdrawals WHERE store_slug = $1 ORDER BY requested_at DESC LIMIT 50`,
				[client.slug]
			),
			pool.query(
				`SELECT 'commission' AS kind, id, commission_cents AS amount_cents,
				        description, created_at, 'credit' AS direction, NULL AS status
				 FROM client_commissions WHERE store_slug = $1
				 UNION ALL
				 SELECT 'withdrawal' AS kind, id, amount_cents,
				        'Saque solicitado' AS description, requested_at AS created_at, 'debit' AS direction, status
				 FROM client_withdrawals WHERE store_slug = $1
				 ORDER BY created_at DESC LIMIT 120`,
				[client.slug]
			)
		]);

		res.render('cliente_saldo', {
			cliente: client,
			summary,
			withdrawals: withdrawals.rows,
			ledger: ledger.rows,
			success: req.query.success || null,
			error: req.query.error || null
		});
	} catch (e) {
		console.error(e);
		res.status(500).send('Erro ao carregar saldo.');
	}
});

app.post('/cliente/saques', requireClient, async (req, res) => {
	try {
		const client = await loadLoggedClient(req);
		if (!client) return res.redirect('/cliente/login');

		const amountCents = Math.round(Number(String(req.body.amount || '').replace(',', '.')) * 100);
		const pixKey = req.body.pix_key ? String(req.body.pix_key).trim() : (client.pix_key || '');

		if (!Number.isFinite(amountCents) || amountCents < 1000) {
			return res.redirect('/cliente/saldo?error=valor');
		}
		if (!pixKey) {
			return res.redirect('/cliente/saldo?error=chave');
		}

		const summary = await getClientSummary(client.slug);
		if (amountCents > summary.available) {
			return res.redirect('/cliente/saldo?error=saldo');
		}

		await pool.query(
			`INSERT INTO client_withdrawals (store_slug, amount_cents, pix_key, status) VALUES ($1, $2, $3, 'pending')`,
			[client.slug, amountCents, pixKey]
		);
		if (!client.pix_key) {
			await pool.query('UPDATE stores SET pix_key = $1 WHERE id = $2', [pixKey, client.id]);
		}
		sendTelegramMessage([
			'🏦 <b>Nova solicitação de saque!</b>',
			'',
			`👤 Cliente: ${escapeTelegram(client.name)} (${escapeTelegram(client.slug)})`,
			`💵 Valor: ${formatBRL(amountCents)}`,
			`🔑 Chave Pix: ${escapeTelegram(pixKey)}`
		].join('\n')).catch(() => {});
		res.redirect('/cliente/saldo?success=1');
	} catch (e) {
		console.error(e);
		res.redirect('/cliente/saldo?error=interno');
	}
});

app.get('/cliente/senha', requireClient, async (req, res) => {
	const client = await loadLoggedClient(req);
	if (!client) return res.redirect('/cliente/login');
	res.render('cliente_senha', { cliente: client, success: req.query.success || null, error: req.query.error || null });
});

app.post('/cliente/senha', requireClient, async (req, res) => {
	try {
		const client = await loadLoggedClient(req);
		if (!client) return res.redirect('/cliente/login');

		const current = req.body.current ? String(req.body.current) : '';
		const newPassword = req.body.new_password ? String(req.body.new_password) : '';
		const confirm = req.body.confirm_password ? String(req.body.confirm_password) : '';

		if (!verifyPassword(current, client.password_hash)) {
			return res.redirect('/cliente/senha?error=atual');
		}
		if (newPassword.length < 6 || newPassword !== confirm) {
			return res.redirect('/cliente/senha?error=nova');
		}
		await pool.query('UPDATE stores SET password_hash = $1 WHERE id = $2', [hashPassword(newPassword), client.id]);
		res.redirect('/cliente/senha?success=1');
	} catch (e) {
		console.error(e);
		res.redirect('/cliente/senha?error=interno');
	}
});

app.get('/cliente/dados', requireClient, async (req, res) => {
	const client = await loadLoggedClient(req);
	if (!client) return res.redirect('/cliente/login');
	res.render('cliente_dados', { cliente: client, success: req.query.success || null, error: req.query.error || null });
});

app.post('/cliente/dados', requireClient, async (req, res) => {
	try {
		const client = await loadLoggedClient(req);
		if (!client) return res.redirect('/cliente/login');

		const name = req.body.name ? String(req.body.name).trim() : '';
		const email = req.body.email ? String(req.body.email).trim().toLowerCase() : '';
		const phone = req.body.phone ? String(req.body.phone).trim() : null;
		const cpf = req.body.cpf ? String(req.body.cpf).trim() : null;
		const pixKey = req.body.pix_key ? String(req.body.pix_key).trim() : null;

		if (!name || !email || !email.includes('@')) {
			return res.redirect('/cliente/dados?error=dados');
		}
		const conflict = await pool.query(
			'SELECT id FROM stores WHERE LOWER(email) = LOWER($1) AND id <> $2',
			[email, client.id]
		);
		if (conflict.rows.length > 0) {
			return res.redirect('/cliente/dados?error=email');
		}

		await pool.query(
			`UPDATE stores SET name = $1, email = $2, phone = $3, cpf = $4, pix_key = $5, updated_at = CURRENT_TIMESTAMP WHERE id = $6`,
			[name, email, phone, cpf, pixKey, client.id]
		);
		req.session.client = { id: client.id, slug: client.slug, name, email };
		res.redirect('/cliente/dados?success=1');
	} catch (e) {
		console.error(e);
		res.redirect('/cliente/dados?error=interno');
	}
});

// Admin - Dashboard de Produtos
app.get('/admin/produtos', requireAuth, async (req, res) => {
	const allProducts = await getAllProducts();
	res.render('admin_products', { products: allProducts });
});

// Admin - Gerenciamento de Categorias
app.get('/admin/categorias', requireAuth, async (req, res) => {
	try {
		const categories = await getAllCategories();
		res.render('admin_categories', { categories });
	} catch (e) {
		console.error(e);
		res.status(500).send('Erro ao carregar categorias.');
	}
});

app.post('/admin/categorias', requireAuth, async (req, res) => {
	const { name } = req.body;
	if (!name || !name.trim()) {
		return res.status(400).send('Nome da categoria é obrigatório.');
	}
	try {
		await pool.query(
			`INSERT INTO categories (name) VALUES ($1) ON CONFLICT (name) DO NOTHING`,
			[name.trim()]
		);
		res.redirect('/admin/categorias?success=1');
	} catch (e) {
		console.error(e);
		res.status(500).send('Erro ao cadastrar categoria.');
	}
});
app.post('/admin/categorias/excluir/:id', requireAuth, async (req, res) => {
	try {
		await pool.query('DELETE FROM categories WHERE id = $1', [req.params.id]);
		res.redirect('/admin/categorias?success=2');
	} catch (e) {
		console.error(e);
		res.status(500).send('Erro ao excluir categoria.');
	}
});

// Admin - Configurações da Loja e do Banner Rotativo
app.get('/admin/configuracao', requireAuth, async (req, res) => {
	try {
		const { rows } = await pool.query('SELECT * FROM stores WHERE slug = $1', [req.store.slug]);
		const store = rows[0];
		const banners = await getAllBanners();
		res.render('admin_config', {
			store,
			banners,
			userRole: req.session.userRole,
			success: req.query.success || null,
			error: req.query.error || null
		});
	} catch (e) {
		console.error(e);
		res.status(500).send('Erro ao carregar configurações.');
	}
});

app.post('/admin/configuracao', requireAuth, upload.fields([{ name: 'logoFile', maxCount: 1 }, { name: 'bannerImageFile', maxCount: 1 }]), async (req, res) => {
	const {
		name, logoUrl, resendApiKey, resendFrom, mpAccessToken, removeLogo
	} = req.body;

	try {
		const { rows: currentStoreRows } = await pool.query('SELECT logo_url, mp_access_token FROM stores WHERE slug = $1', [req.store.slug]);
		const oldLogoUrl = currentStoreRows[0]?.logo_url;
		const existingToken = currentStoreRows[0]?.mp_access_token || '';

		let finalLogoUrl = logoUrl || '';
		if (removeLogo === 'true') {
			finalLogoUrl = '';
			if (oldLogoUrl) {
				deleteLocalFile(oldLogoUrl);
			}
		} else if (req.files && req.files['logoFile'] && req.files['logoFile'][0]) {
			finalLogoUrl = '/images/produtos/' + req.files['logoFile'][0].filename;
			if (oldLogoUrl) {
				deleteLocalFile(oldLogoUrl);
			}
		}

		await pool.query(
			`UPDATE stores SET
				name = $1,
				logo_url = $2,
				resend_api_key = $3,
				resend_from = $4,
				mp_access_token = $5
			 WHERE slug = $6`,
			[
				name || '',
				finalLogoUrl || null,
				resendApiKey || null,
				resendFrom || null,
				(mpAccessToken && String(mpAccessToken).trim()) ? String(mpAccessToken).trim() : existingToken,
				req.store.slug
			]
		);
		res.redirect('/admin/configuracao?success=1');
	} catch (e) {
		console.error(e);
		res.status(500).send('Erro ao salvar configurações.');
	}
});

// Admin - Adicionar imagem(ns) ao banner rotativo
app.post('/admin/banners', requireAuth, upload.array('bannerFiles', 10), async (req, res) => {
	try {
		const imageUrl = req.body && req.body.imageUrl ? String(req.body.imageUrl).trim() : '';
		const linkUrl = req.body && req.body.linkUrl ? String(req.body.linkUrl).trim() : null;
		const files = req.files || [];

		const imagesToAdd = [];
		for (const file of files) {
			imagesToAdd.push('/images/produtos/' + file.filename);
		}
		if (imageUrl) {
			imagesToAdd.push(imageUrl);
		}

		if (imagesToAdd.length === 0) {
			return res.redirect('/admin/configuracao?error=banner-vazio#banners-section');
		}

		const { rows: maxRows } = await pool.query('SELECT COALESCE(MAX(sort_order), 0)::int AS max_order FROM banners');
		let nextOrder = (maxRows[0]?.max_order || 0) + 1;

		for (const img of imagesToAdd) {
			await pool.query(
				`INSERT INTO banners (image_url, link_url, sort_order, active) VALUES ($1, $2, $3, TRUE)`,
				[img, linkUrl || null, nextOrder++]
			);
		}

		res.redirect('/admin/configuracao?success=banner-add#banners-section');
	} catch (e) {
		console.error('Erro ao adicionar banner:', e);
		res.status(500).send('Erro ao adicionar banner.');
	}
});

// Admin - Reordenar imagens do banner rotativo
app.post('/admin/banners/reordenar', requireAuth, async (req, res) => {
	try {
		const { ids } = req.body || {};
		if (Array.isArray(ids) && ids.length > 0) {
			for (let i = 0; i < ids.length; i++) {
				const id = parseInt(ids[i], 10);
				if (Number.isInteger(id)) {
					await pool.query('UPDATE banners SET sort_order = $1 WHERE id = $2', [i + 1, id]);
				}
			}
			return res.json({ success: true });
		}
		return res.status(400).json({ success: false, error: 'Lista de IDs inválida.' });
	} catch (e) {
		console.error('Erro ao reordenar banners:', e);
		return res.status(500).json({ success: false, error: 'Erro ao reordenar banners.' });
	}
});

// Admin - Excluir imagem do banner rotativo
app.post('/admin/banners/excluir/:id', requireAuth, async (req, res) => {
	try {
		const { rows } = await pool.query('SELECT image_url FROM banners WHERE id = $1', [req.params.id]);
		if (rows.length > 0 && rows[0].image_url) {
			deleteLocalFile(rows[0].image_url);
		}
		await pool.query('DELETE FROM banners WHERE id = $1', [req.params.id]);
		res.redirect('/admin/configuracao?success=banner-del#banners-section');
	} catch (e) {
		console.error('Erro ao excluir banner:', e);
		res.status(500).send('Erro ao excluir banner.');
	}
});

// Admin - Cadastro de Produtos
app.get('/admin/produtos/novo', requireAuth, async (req, res) => {
	const nextId = await getNextProductId();
	const allProducts = await getAllProducts();
	const categories = await getAllCategories();
	res.render('admin_product_create', { products: allProducts, nextId, categories });
});

app.post('/admin/produtos', requireAuth, upload.fields([{ name: 'thumbImages', maxCount: 10 }]), async (req, res) => {
	const {
		id, name, price, priceBefore, priceUpsell, urlProduto, tutorialVideo, moreInfo,
		development, nameSoft, version, licence, formart, description,
		orderbump, upsell, emailMessage, categoryId, systemType, externalCheckoutUrl,
		relevanceOrder
	} = req.body;

	let thumbPaths = req.body.thumbs ? (Array.isArray(req.body.thumbs) ? req.body.thumbs : [req.body.thumbs]) : [];
	thumbPaths = thumbPaths.map(t => t.trim()).filter(Boolean);

	if (req.files && req.files['thumbImages']) {
		req.files['thumbImages'].forEach(file => {
			thumbPaths.push('produtos/' + file.filename);
		});
	}

	const imagePath = thumbPaths[0] || '';

	let parsedQuestions = [];
	if (req.body.questions && Array.isArray(req.body.questions)) {
		parsedQuestions = req.body.questions;
	} else if (req.body.questions && typeof req.body.questions === 'object') {
		parsedQuestions = Object.values(req.body.questions);
	}
	parsedQuestions = parsedQuestions.filter(q => q && typeof q === 'object' && q.question);

	let parsedPinions = [];
	if (req.body.pinions && Array.isArray(req.body.pinions)) {
		parsedPinions = req.body.pinions;
	} else if (req.body.pinions && typeof req.body.pinions === 'object') {
		parsedPinions = Object.values(req.body.pinions);
	}
	parsedPinions = parsedPinions.filter(p => p && typeof p === 'object' && p.pinion);

	const catId = categoryId ? parseInt(categoryId) : null;
	const sysType = systemType || null;

	try {
		await pool.query(
			`INSERT INTO products (
				id, name, price_before, price, price_upsell, url_produto, tutorial_video, more_info,
				image, thumbs, development, name_soft, version, licence, formart, description,
				orderbump, upsell, relation_products, pinions, questions, active, email_message,
				category_id, system_type, external_checkout_url, relevance_order
			) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27)`,
			[
				id || `PROD${Date.now()}`,
				name || '',
				Number(priceBefore) || 0,
				Number(price) || 0,
				priceUpsell ? Number(priceUpsell) : null,
				urlProduto || '',
				tutorialVideo || '',
				moreInfo || '',
				imagePath || '',
				JSON.stringify(thumbPaths),
				development || '',
				nameSoft || '',
				version || '',
				licence || '',
				formart || '',
				description || '',
				orderbump || '',
				upsell || '',
				JSON.stringify([]),
				JSON.stringify(parsedPinions),
				JSON.stringify(parsedQuestions),
				true,
				emailMessage || '',
				catId,
				sysType,
				externalCheckoutUrl || '',
				parseInt(relevanceOrder) || 0
			]
		);
		res.redirect('/admin/produtos/novo?success=1');
	} catch (e) {
		console.error(e);
		res.status(500).send('Erro ao salvar produto no banco de dados.');
	}
});

// Admin - Edição de Produtos
app.get('/admin/produtos/editar/:id', requireAuth, async (req, res) => {
	const product = await getProductById(req.params.id);
	if (!product) return res.status(404).send('Produto não encontrado');
	const allProducts = await getAllProducts();
	const categories = await getAllCategories();
	res.render('admin_product_edit', { product, products: allProducts, categories });
});

app.post('/admin/produtos/editar/:id', requireAuth, upload.fields([{ name: 'thumbImages', maxCount: 10 }]), async (req, res) => {
	const {
		name, price, priceBefore, priceUpsell, urlProduto, tutorialVideo, moreInfo,
		development, nameSoft, version, licence, formart, description,
		orderbump, upsell, emailMessage, categoryId, systemType, externalCheckoutUrl,
		relevanceOrder
	} = req.body;

	let thumbPaths = req.body.thumbs ? (Array.isArray(req.body.thumbs) ? req.body.thumbs : [req.body.thumbs]) : [];
	thumbPaths = thumbPaths.map(t => t.trim()).filter(Boolean);

	if (req.files && req.files['thumbImages']) {
		req.files['thumbImages'].forEach(file => {
			thumbPaths.push('produtos/' + file.filename);
		});
	}

	const imagePath = thumbPaths[0] || '';

	let parsedQuestions = [];
	if (req.body.questions && Array.isArray(req.body.questions)) {
		parsedQuestions = req.body.questions;
	} else if (req.body.questions && typeof req.body.questions === 'object') {
		parsedQuestions = Object.values(req.body.questions);
	}
	parsedQuestions = parsedQuestions.filter(q => q && typeof q === 'object' && q.question);

	let parsedPinions = [];
	if (req.body.pinions && Array.isArray(req.body.pinions)) {
		parsedPinions = req.body.pinions;
	} else if (req.body.pinions && typeof req.body.pinions === 'object') {
		parsedPinions = Object.values(req.body.pinions);
	}
	parsedPinions = parsedPinions.filter(p => p && typeof p === 'object' && p.pinion);

	const catId = categoryId ? parseInt(categoryId) : null;
	const sysType = systemType || null;

	try {
		await pool.query(
			`UPDATE products SET
				name = $1, price_before = $2, price = $3, price_upsell = $4, url_produto = $5,
				tutorial_video = $6, more_info = $7, image = $8, thumbs = $9, development = $10,
				name_soft = $11, version = $12, licence = $13, formart = $14, description = $15,
				orderbump = $16, upsell = $17, pinions = $18, questions = $19, email_message = $20,
				category_id = $21, system_type = $22, external_checkout_url = $23, relevance_order = $24
			 WHERE id = $25`,
			[
				name || '',
				Number(priceBefore) || 0,
				Number(price) || 0,
				priceUpsell ? Number(priceUpsell) : null,
				urlProduto || '',
				tutorialVideo || '',
				moreInfo || '',
				imagePath || '',
				JSON.stringify(thumbPaths),
				development || '',
				nameSoft || '',
				version || '',
				licence || '',
				formart || '',
				description || '',
				orderbump || '',
				upsell || '',
				JSON.stringify(parsedPinions),
				JSON.stringify(parsedQuestions),
				emailMessage || '',
				catId,
				sysType,
				externalCheckoutUrl || '',
				parseInt(relevanceOrder) || 0,
				req.params.id
			]
		);
		res.redirect('/admin/produtos?success=2');
	} catch (e) {
		console.error(e);
		res.status(500).send('Erro ao editar produto no banco de dados.');
	}
});

// Admin - Reordenar Produtos por Drag and Drop
app.post('/admin/produtos/reordenar', requireAuth, async (req, res) => {
	const { ids } = req.body;
	if (!ids || !Array.isArray(ids)) {
		return res.status(400).json({ success: false, error: 'Array de IDs inválido.' });
	}
	try {
		for (let i = 0; i < ids.length; i++) {
			const id = ids[i];
			const newOrder = ids.length - i;
			await pool.query('UPDATE products SET relevance_order = $1 WHERE id = $2', [newOrder, id]);
		}
		res.json({ success: true });
	} catch (e) {
		console.error('Erro ao reordenar produtos:', e);
		res.status(500).json({ success: false, error: 'Erro ao reordenar produtos no banco de dados.' });
	}
});

// Admin - Upload AJAX para Miniaturas/Imagens
app.post('/admin/upload-ajax', requireAuth, upload.single('imageFile'), (req, res) => {
	if (!req.file) {
		return res.status(400).json({ success: false, error: 'Nenhum arquivo enviado' });
	}
	res.json({ success: true, path: 'produtos/' + req.file.filename });
});

// Admin - Alternar Status (Ativo/Inativo)
app.post('/admin/produtos/status/:id', requireAuth, async (req, res) => {
	try {
		await pool.query('UPDATE products SET active = NOT active WHERE id = $1', [req.params.id]);
		res.redirect('/admin/produtos');
	} catch (e) {
		console.error(e);
		res.status(500).send('Erro ao alterar status');
	}
});

// Admin - Excluir Produto
app.post('/admin/produtos/excluir/:id', requireAuth, async (req, res) => {
	try {
		await pool.query('DELETE FROM products WHERE id = $1', [req.params.id]);
		res.redirect('/admin/produtos?success=3');
	} catch (e) {
		console.error(e);
		res.status(500).send('Erro ao excluir produto');
	}
});

// Página de detalhe do produto com formulário de e-mail
app.get('/produto/:id', async (req, res) => {
	try {
		const { id } = req.params;
		const activeProducts = await getActiveProducts();
		const product = activeProducts.find(p => p.id === id);
		if (!product) return res.status(404).send('Produto não encontrado');

		// Registrar evento 'visited' no backend garantindo que qualquer acesso seja salvo
		const clientIp = getClientIp(req);
		const clientDevice = (/Mobi|Android|iPhone|iPad/i.test(req.headers['user-agent'] || '') ? 'Mobile' : 'Desktop');
		const storeSlug = getAttributionSlug(req);

		await pool.query(
			`INSERT INTO customer_logs (session_id, product_id, product_name, store_slug, event_type, ip_address, device)
			 VALUES ($1, $2, $3, $4, 'visited', $5, $6)`,
			[req.sessionID || 'guest', product.id, product.name, storeSlug, clientIp, clientDevice]
		).catch(e => console.error('Erro ao registrar log de visita no backend:', e));

		let relatedProducts = [];
		if (product.relationProducts && product.relationProducts.length > 0) {
			relatedProducts = activeProducts.filter(p => product.relationProducts.includes(p.id));
		} else {
			// Pega até 4 produtos diferentes do atual de forma aleatória
			const otherProducts = activeProducts.filter(p => p.id !== product.id);
			const shuffled = [...otherProducts].sort(() => 0.5 - Math.random());
			relatedProducts = shuffled.slice(0, 4);
		}

		const orderbumpProduct = product.orderbump ? activeProducts.find(p => p.id === product.orderbump) : null;

		let isFavorite = false;
		if (req.session && req.session.client && req.session.client.slug) {
			const fav = await pool.query(
				'SELECT id FROM client_favorites WHERE store_slug = $1 AND product_id = $2',
				[req.session.client.slug, product.id]
			).catch(() => ({ rows: [] }));
			isFavorite = fav.rows.length > 0;
		}

		res.render('product_detail', { product, relatedProducts, orderbumpProduct, isFavorite });
	} catch (err) {
		console.error(err);
		res.status(500).send('Erro ao carregar detalhes do produto');
	}
});

// Rota de tracking de eventos do frontend
app.post('/track-event', async (req, res) => {
	try {
		const { eventType, productId, ipAddress, device } = req.body;
		if (!eventType || !productId) {
			return res.status(400).send('eventType e productId são obrigatórios.');
		}
		const product = await getProductById(productId);
		const productName = product ? product.name : 'Desconhecido';

		let clientIp = getClientIp(req);
		if ((!clientIp || clientIp === '127.0.0.1') && ipAddress) {
			clientIp = ipAddress;
		}
		const sessionId = req.sessionID || 'guest';
		const clientDevice = device || (/Mobi|Android|iPhone|iPad/i.test(req.headers['user-agent'] || '') ? 'Mobile' : 'Desktop');

		if (eventType === 'clicked_checkout') {
			const { rows: recentClick } = await pool.query(
				`SELECT 1 FROM customer_logs
				 WHERE event_type = 'clicked_checkout'
				   AND product_id = $1
				   AND (ip_address = $2 OR session_id = $3)
				   AND created_at >= NOW() - INTERVAL '15 seconds'
				 LIMIT 1`,
				[productId, clientIp, sessionId]
			);
			if (recentClick.length > 0) {
				return res.sendStatus(200);
			}
		}

		await pool.query(
			`INSERT INTO customer_logs (session_id, product_id, product_name, store_slug, event_type, ip_address, device)
			 VALUES ($1, $2, $3, $4, $5, $6, $7)`,
			[sessionId, productId, productName, getAttributionSlug(req), eventType, clientIp, clientDevice]
		);
		return res.sendStatus(200);
	} catch (e) {
		console.error('Erro /track-event:', e);
		return res.sendStatus(500);
	}
});

// Admin - Dashboard de Tracking global (Apenas Master Admin)
app.get('/admin/tracking', requireAuth, requireGlobalAdmin, async (req, res) => {
	try {
		const { rows: logs } = await pool.query(`
			SELECT cl.*, s.name as store_name
			FROM customer_logs cl
			LEFT JOIN stores s ON cl.store_slug = s.slug
			ORDER BY cl.created_at DESC
			LIMIT 1000
		`);

		// Estatísticas básicas e por dispositivo
		const { rows: stats } = await pool.query(`
			SELECT 
				COUNT(CASE WHEN event_type = 'visited' THEN 1 END) as visits,
				COUNT(CASE WHEN event_type = 'clicked_checkout' THEN 1 END) as clicks,
				COUNT(CASE WHEN event_type = 'form_submitted' THEN 1 END) as forms,
				COUNT(CASE WHEN event_type = 'paid' THEN 1 END) as purchases,

				COUNT(CASE WHEN event_type = 'visited' AND COALESCE(device, 'Desktop') = 'Mobile' THEN 1 END) as mobile_visits,
				COUNT(CASE WHEN event_type = 'clicked_checkout' AND COALESCE(device, 'Desktop') = 'Mobile' THEN 1 END) as mobile_clicks,
				COUNT(CASE WHEN event_type = 'form_submitted' AND COALESCE(device, 'Desktop') = 'Mobile' THEN 1 END) as mobile_forms,
				COUNT(CASE WHEN event_type = 'paid' AND COALESCE(device, 'Desktop') = 'Mobile' THEN 1 END) as mobile_purchases,

				COUNT(CASE WHEN event_type = 'visited' AND COALESCE(device, 'Desktop') = 'Desktop' THEN 1 END) as desktop_visits,
				COUNT(CASE WHEN event_type = 'clicked_checkout' AND COALESCE(device, 'Desktop') = 'Desktop' THEN 1 END) as desktop_clicks,
				COUNT(CASE WHEN event_type = 'form_submitted' AND COALESCE(device, 'Desktop') = 'Desktop' THEN 1 END) as desktop_forms,
				COUNT(CASE WHEN event_type = 'paid' AND COALESCE(device, 'Desktop') = 'Desktop' THEN 1 END) as desktop_purchases
			FROM customer_logs
		`);

		// Agrupar logs por IP em memória
		const groupedLogs = {};
		for (const log of logs) {
			const ip = log.ip_address || 'Desconhecido';
			if (!groupedLogs[ip]) {
				groupedLogs[ip] = {
					ip_address: ip,
					device: log.device || 'Desktop',
					store_name: log.store_name || log.store_slug || 'ComprasLivre',
					last_activity: log.created_at,
					activities: [],
					email: log.email || null,
					whatsapp: log.whatsapp || null,
					purchased: false,
					log_ids: []
				};
			}
			groupedLogs[ip].activities.push({
				id: log.id,
				event_type: log.event_type,
				product_name: log.product_name,
				created_at: log.created_at,
				email: log.email,
				whatsapp: log.whatsapp
			});
			groupedLogs[ip].log_ids.push(log.id);
			if (log.event_type === 'paid') {
				groupedLogs[ip].purchased = true;
			}
			if (log.email && !groupedLogs[ip].email) groupedLogs[ip].email = log.email;
			if (log.whatsapp && !groupedLogs[ip].whatsapp) groupedLogs[ip].whatsapp = log.whatsapp;
			if (log.device && log.device !== 'Desktop') groupedLogs[ip].device = log.device;
		}
		
		// Ordena os IPs pela atividade mais recente
		const groupedLogsList = Object.values(groupedLogs).sort((a, b) => new Date(b.last_activity) - new Date(a.last_activity));

		// Filtros por checkbox: pagos, dados, clicou (podem ser combinados)
		const allowedFilters = ['pagos', 'dados', 'clicou'];
		const rawFilters = [].concat(req.query.f || []).flatMap(v => String(v).split(','));
		const filters = rawFilters.map(f => String(f).trim().toLowerCase()).filter(f => allowedFilters.includes(f));
		const uniqueFilters = [...new Set(filters)];

		let filteredLogs = groupedLogsList;
		if (uniqueFilters.length > 0) {
			filteredLogs = groupedLogsList.filter(group => uniqueFilters.every(filter => {
				if (filter === 'pagos') return group.purchased === true;
				if (filter === 'dados') return group.activities.some(a => a.event_type === 'form_submitted');
				if (filter === 'clicou') return group.activities.some(a => a.event_type === 'clicked_checkout');
				return true;
			}));
		}

		res.render('admin_tracking', {
			logs: filteredLogs,
			stats: stats[0],
			filters: uniqueFilters,
			totalGroups: groupedLogsList.length,
			shownGroups: filteredLogs.length
		});
	} catch (e) {
		console.error(e);
		res.status(500).send('Erro ao carregar dashboard de tracking.');
	}
});

// Admin - Excluir logs selecionados do tracking (Apenas Master Admin)
app.post('/admin/tracking/delete', requireAuth, requireGlobalAdmin, async (req, res) => {
	try {
		const { logIds } = req.body;
		if (logIds && Array.isArray(logIds) && logIds.length > 0) {
			let flattenedIds = [];
			for (const val of logIds) {
				if (typeof val === 'string' && val.includes(',')) {
					flattenedIds.push(...val.split(','));
				} else {
					flattenedIds.push(val);
				}
			}
			const ids = flattenedIds.map(id => parseInt(id)).filter(Number.isInteger);
			if (ids.length > 0) {
				await pool.query('DELETE FROM customer_logs WHERE id = ANY($1)', [ids]);
			}
		}
		return res.redirect('/admin/tracking?success=deleted');
	} catch (e) {
		console.error('Erro ao excluir logs:', e);
		return res.status(500).send('Erro ao excluir logs.');
	}
});

// Comprar produto e renderizar checkout
app.post('/buy/:id', async (req, res) => {
	try {
		const { id } = req.params;
		const email = (req.body && req.body.email) ? String(req.body.email).trim() : '';
		const whatsapp = (req.body && req.body.whatsapp) ? String(req.body.whatsapp).trim() : '';
		const orderbumpId = (req.body && req.body.orderbumpId) ? String(req.body.orderbumpId) : null;

		const activeProducts = await getActiveProducts();
		const product = activeProducts.find(p => p.id === id);
		if (!product) return res.status(404).send('Produto não encontrado');

		let clientIp = (req.body && req.body.ip_address) ? String(req.body.ip_address).trim() : '';
		if (!clientIp || clientIp === '172.18.0.1' || clientIp === '::ffff:172.18.0.1') {
			clientIp = getClientIp(req);
		} else {
			if (clientIp.includes(',')) clientIp = clientIp.split(',')[0].trim();
			if (clientIp.startsWith('::ffff:')) clientIp = clientIp.substring(7);
		}
		const clientDevice = (req.body && req.body.device) ? String(req.body.device).trim() : (/Mobi|Android/i.test(req.headers['user-agent'] || '') ? 'Mobile' : 'Desktop');

		const storeSlug = getAttributionSlug(req);
		const sessionId = req.sessionID || 'guest';

		// Garantir que o clique no botão de comprar seja sempre contabilizado no funil
		try {
			const { rows: recentClick } = await pool.query(
				`SELECT 1 FROM customer_logs
				 WHERE event_type = 'clicked_checkout'
				   AND product_id = $1
				   AND (ip_address = $2 OR session_id = $3)
				   AND created_at >= NOW() - INTERVAL '15 seconds'
				 LIMIT 1`,
				[id, clientIp, sessionId]
			);
			if (recentClick.length === 0) {
				await pool.query(
					`INSERT INTO customer_logs (session_id, product_id, product_name, store_slug, event_type, ip_address, device)
					 VALUES ($1, $2, $3, $4, 'clicked_checkout', $5, $6)`,
					[sessionId, id, product.name, storeSlug, clientIp, clientDevice]
				);
			}
		} catch (e) {
			console.error('Erro ao registrar log de clicked_checkout:', e);
		}

		// Registrar 'form_submitted' aqui apenas se o formulário enviou e-mail ou WhatsApp
		if (email || whatsapp) {
			await pool.query(
				`INSERT INTO customer_logs (session_id, product_id, product_name, store_slug, event_type, email, whatsapp, ip_address, device)
				 VALUES ($1, $2, $3, $4, 'form_submitted', $5, $6, $7, $8)`,
				[sessionId, id, product.name, storeSlug, email || null, whatsapp || null, clientIp, clientDevice]
			).catch(e => console.error('Erro ao registrar log de form_submitted:', e));
		}

		let amount = product.price;
		let description = product.name;

		if (orderbumpId) {
			const bumpProduct = activeProducts.find(p => p.id === orderbumpId);
			if (bumpProduct) {
				amount += bumpProduct.price;
				description += ' + ' + bumpProduct.name;
			}
		}

		// Forma de pagamento escolhida na página do produto (pix | card)
		const requestedMethod = (req.body && req.body.payment_method) ? String(req.body.payment_method) : 'pix';
		const paymentMethod = requestedMethod === 'card' ? 'card' : 'pix';

		// Desconto de boas-vindas: R$ 20 somente no Pix em compras a partir de R$ 50
		const rawDiscount = req.body ? req.body.useDiscount : false;
		const wantsDiscount = rawDiscount === true || rawDiscount === 'true' || rawDiscount === 'on' || rawDiscount === 1 || rawDiscount === '1';
		const baseCents = Math.round(amount * 100);
		const discountCents = (paymentMethod === 'pix' && wantsDiscount && baseCents >= 5000) ? 2000 : 0;

		// Redireciona para o checkout unificado (Pix e Cartão)
		const accessToken = generateAccessToken();
		const finalTarget = `/funil/${accessToken}`;
		await pool.query(
			`INSERT INTO payments (amount, description, target_url, access_token, status, email, product_url, whatsapp, product_name, store_slug, ip_address, device, product_id, payment_method, discount_cents)
			 VALUES ($1, $2, $3, $4, 'pending', $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
			[baseCents, description, finalTarget, accessToken, email || null, product.urlProduto || null, whatsapp || null, product.name || null, storeSlug, clientIp, clientDevice, product.id, paymentMethod, discountCents]
		);
		return res.redirect(`/checkout/${accessToken}`);
	} catch (err) {
		console.error('Erro /buy:', err);
		return res.status(500).send(`Erro ao iniciar compra: ${err.message || err}`);
	}
});

// GET /checkout/:token - Renderiza tela de pagamento
app.get('/checkout/:token', async (req, res) => {
	try {
		const { token } = req.params;
		const { rows } = await pool.query(
			`SELECT * FROM payments WHERE access_token = $1`,
			[token]
		);
		const row = rows[0];
		if (!row) return res.status(404).send('Token de checkout inválido');

		const activeProducts = await getActiveProducts();
		let product = activeProducts.find(p => p.id === row.product_id);
		if (!product) {
			product = activeProducts.find(p => p.name === row.product_name || (row.description && row.description.includes(p.name)));
		}
		if (!product) return res.status(404).send('Produto não encontrado');

		if (row.status === 'paid') return res.redirect(`/acesso/${token}`);

		const method = (row.payment_method === 'card' || row.payment_method === 'credit_card') ? 'card' : 'pix';
		const baseCents = Number(row.amount) || 0;
		const storedDiscount = (method === 'pix' && baseCents >= 5000) ? (Number(row.discount_cents) || 0) : 0;

		return res.render('checkout_payment', {
			payment: row,
			product,
			amount: baseCents / 100,
			method,
			customerName: row.customer_name || '',
			promoDiscount: 20,
			promoMin: 50,
			discountCents: storedDiscount,
			token,
			hidePromoGift: true,
			mpPublicKey: req.store.mp_public_key || process.env.MP_PUBLIC_KEY || ''
		});
	} catch (err) {
		console.error('Erro ao carregar checkout:', err);
		return res.status(500).send('Erro ao carregar checkout');
	}
});

// POST /checkout/pix/:token - Cria o pagamento Pix no Mercado Pago via AJAX
app.post('/checkout/pix/:token', async (req, res) => {
	try {
		const { token } = req.params;
		const { rows } = await pool.query(
			`SELECT * FROM payments WHERE access_token = $1`,
			[token]
		);
		const row = rows[0];
		if (!row) return res.status(404).json({ error: 'Checkout não encontrado' });

		// Desconto de boas-vindas definido na página do produto (Pix em compras a partir de R$ 50)
		const PROMO_MIN_CENTS = 5000;
		const PROMO_DISCOUNT_CENTS = 2000;
		const baseCents = Number(row.amount) || 0;
		let discountCents = (baseCents >= PROMO_MIN_CENTS)
			? Math.min(Number(row.discount_cents) || 0, PROMO_DISCOUNT_CENTS)
			: 0;

		// Compatibilidade: sessões antigas podiam enviar o desconto pelo corpo da requisição
		if (discountCents === 0 && req.body && req.body.useDiscount && baseCents >= PROMO_MIN_CENTS) {
			const rawDiscount = req.body.useDiscount;
			if (rawDiscount === true || rawDiscount === 'true' || rawDiscount === 'on' || rawDiscount === 1 || rawDiscount === '1') {
				discountCents = PROMO_DISCOUNT_CENTS;
			}
		}

		const amount = (baseCents - discountCents) / 100;

		// Cria o Pix no Mercado Pago
		const transactionAmount = Number(amount.toFixed(2));
		const idempotency = crypto.randomUUID();

		let email = row.email;
		let whatsapp = row.whatsapp;
		let customerName = row.customer_name || '';
		if (req.body.email && req.body.email.trim() !== '') {
			email = req.body.email.trim();
		}
		if (req.body.whatsapp && req.body.whatsapp.trim() !== '') {
			whatsapp = req.body.whatsapp.trim();
		}
		if (req.body.name && String(req.body.name).trim() !== '') {
			customerName = String(req.body.name).trim();
		}

		// Atualizar banco com os dados preenchidos no checkout
		if (email !== row.email || whatsapp !== row.whatsapp || customerName !== (row.customer_name || '')) {
			await pool.query(
				`UPDATE payments SET email = $1, whatsapp = $2, customer_name = $3 WHERE access_token = $4`,
				[email, whatsapp, customerName || null, token]
			).catch(e => console.error('Erro ao atualizar dados do cliente no pagamento:', e));
		}

		// Registrar 'form_submitted' no funil de tracking quando o cliente preenche os dados no checkout
		if (email || whatsapp) {
			const logIp = row.ip_address || getClientIp(req);
			const logDevice = row.device || (/Mobi|Android|iPhone|iPad/i.test(req.headers['user-agent'] || '') ? 'Mobile' : 'Desktop');
			await pool.query(
				`INSERT INTO customer_logs (session_id, product_id, product_name, store_slug, event_type, email, whatsapp, ip_address, device)
				 SELECT $1, $2, $3, $4, 'form_submitted', $5, $6, $7, $8
				 WHERE NOT EXISTS (
					SELECT 1 FROM customer_logs
					WHERE event_type = 'form_submitted'
					  AND product_id = $2
					  AND ip_address = $7
					  AND COALESCE(email, '') = COALESCE($5, '')
					  AND created_at >= NOW() - INTERVAL '60 seconds'
				 )`,
				[req.sessionID || 'guest', row.product_id || null, row.product_name || null, row.store_slug || 'compraslivre', email || null, whatsapp || null, logIp, logDevice]
			).catch(e => console.error('Erro ao registrar form_submitted no Pix:', e));
		}

		const nameParts = customerName ? customerName.split(' ').filter(Boolean) : [];
		const payerFirstName = nameParts.length > 0 ? nameParts[0] : (email ? email.split('@')[0] : 'Cliente');
		const payerLastName = nameParts.length > 1 ? nameParts.slice(1).join(' ') : 'ComprasLivre';

		const payerPayload = {
			email: email || 'cliente@compraslivre.tec',
			first_name: payerFirstName,
			last_name: payerLastName,
			identification: {
				type: 'CPF',
				number: req.body.cpf ? req.body.cpf.replace(/\D/g, '') : '19119119100'
			}
		};

		const requestBody = {
			transaction_amount: transactionAmount,
			payment_method_id: 'pix',
			description: discountCents > 0
				? `${row.description || 'PIX ComprasLivre'} (desconto de R$ ${(discountCents / 100).toFixed(2)} no Pix)`
				: (row.description || 'PIX ComprasLivre'),
			payer: payerPayload
		};

		if (getPublicBase(req)) {
			requestBody.notification_url = `${getPublicBase(req)}/webhook/mercadopago`;
		}

		console.log('Criando pagamento PIX no checkout (Mercado Pago)...', { description: requestBody.description, amount: transactionAmount });
		const paymentClient = getPaymentInstance(process.env.MP_ACCESS_TOKEN);
		const createResp = await paymentClient.create({ body: requestBody }, { idempotencyKey: idempotency });

		const mp = createResp || {};
		const paymentId = mp.id || (mp.body && mp.body.id);
		const pix = (mp.point_of_interaction && mp.point_of_interaction.transaction_data) ||
			(mp.body && mp.body.point_of_interaction && mp.body.point_of_interaction.transaction_data) || {};
		const qrCode = pix.qr_code;
		const qrCodeBase64 = pix.qr_code_base64;

		if (!paymentId || !qrCode) {
			throw new Error('Falha ao gerar PIX no Mercado Pago.');
		}

		// Atualiza o banco de dados local
		await pool.query(
			`UPDATE payments SET payment_id = $1, payment_method = 'pix', discount_cents = $3 WHERE access_token = $2`,
			[paymentId.toString(), token, discountCents]
		);

		return res.json({
			success: true,
			payment_id: paymentId,
			qr_code: qrCode,
			qr_code_base64: qrCodeBase64,
			status: 'pending',
			total: transactionAmount,
			discount: discountCents / 100,
			acesso_url: `/acesso/${token}`,
			status_url: `/status/${paymentId}`
		});
	} catch (err) {
		console.error('Erro ao gerar Pix no checkout:', err.message || err);
		return res.status(500).json({ error: err.message || 'Erro ao gerar Pix' });
	}
});

// POST /checkout/preference/:token - Checkout Pro (cartão) no Mercado Pago
app.post('/checkout/preference/:token', async (req, res) => {
	try {
		const { token } = req.params;
		const { rows } = await pool.query(`SELECT * FROM payments WHERE access_token = $1`, [token]);
		const row = rows[0];
		if (!row) return res.status(404).json({ error: 'Checkout não encontrado' });
		if (row.status === 'paid') return res.json({ success: true, paid: true, acesso_url: `/acesso/${token}` });

		const amount = (Number(row.amount) || 0) / 100;
		if (amount <= 0) return res.status(400).json({ error: 'Valor do pedido inválido.' });

		const email = String(req.body.email || row.email || '').trim();
		if (!email) return res.status(400).json({ error: 'Informe um e-mail válido para continuar.' });

		const whatsapp = String(req.body.whatsapp || row.whatsapp || '').trim();
		const customerName = String(req.body.name || row.customer_name || '').trim();
		const cpf = req.body.cpf ? String(req.body.cpf).replace(/\D/g, '') : '';

		await pool.query(
			`UPDATE payments SET email = $1, whatsapp = $2, customer_name = $3, payment_method = 'card' WHERE access_token = $4`,
			[email, whatsapp || null, customerName || null, token]
		);

		// Registrar 'form_submitted' no funil de tracking quando o cliente preenche os dados no checkout
		if (email || whatsapp) {
			const logIp = row.ip_address || getClientIp(req);
			const logDevice = row.device || (/Mobi|Android|iPhone|iPad/i.test(req.headers['user-agent'] || '') ? 'Mobile' : 'Desktop');
			await pool.query(
				`INSERT INTO customer_logs (session_id, product_id, product_name, store_slug, event_type, email, whatsapp, ip_address, device)
				 SELECT $1, $2, $3, $4, 'form_submitted', $5, $6, $7, $8
				 WHERE NOT EXISTS (
					SELECT 1 FROM customer_logs
					WHERE event_type = 'form_submitted'
					  AND product_id = $2
					  AND ip_address = $7
					  AND COALESCE(email, '') = COALESCE($5, '')
					  AND created_at >= NOW() - INTERVAL '60 seconds'
				 )`,
				[req.sessionID || 'guest', row.product_id || null, row.product_name || null, row.store_slug || 'compraslivre', email || null, whatsapp || null, logIp, logDevice]
			).catch(e => console.error('Erro ao registrar form_submitted no Cartão:', e));
		}

		const publicBase = getPublicBase(req);
		// Token do dono da plataforma (os clientes não recebem diretamente)
		const accessToken = process.env.MP_ACCESS_TOKEN;
		if (!accessToken) throw new Error('Token do Mercado Pago não configurado.');

		const client = new MercadoPagoConfig({ accessToken });
		const preference = new Preference(client);

		const preferenceBody = {
			items: [{
				id: String(row.product_id || token),
				title: row.description || 'Pedido Compras Livre Tec',
				description: row.product_name || undefined,
				quantity: 1,
				currency_id: 'BRL',
				unit_price: Number(amount.toFixed(2))
			}],
			payer: {
				email
			},
			external_reference: token,
			notification_url: `${publicBase}/webhook/mercadopago`,
			back_urls: {
				success: `${publicBase}/checkout/retorno/${token}`,
				pending: `${publicBase}/checkout/retorno/${token}`,
				failure: `${publicBase}/checkout/retorno/${token}`
			},
			auto_return: 'approved',
			statement_descriptor: 'COMPRASLIVRE',
			payment_methods: {
				installments: 12,
				excluded_payment_types: [{ id: 'ticket' }, { id: 'atm' }, { id: 'bank_transfer' }],
				excluded_payment_methods: [{ id: 'pix' }]
			}
		};

		if (customerName) {
			const parts = customerName.split(' ').filter(Boolean);
			preferenceBody.payer.name = parts[0];
			if (parts.length > 1) preferenceBody.payer.surname = parts.slice(1).join(' ');
		}
		if (cpf && (cpf.length === 11 || cpf.length === 14)) {
			preferenceBody.payer.identification = {
				type: cpf.length === 14 ? 'CNPJ' : 'CPF',
				number: cpf
			};
		}

		console.log('Criando preferência de Checkout Pro (cartão)...', { description: row.description, amount });
		const result = await preference.create({ body: preferenceBody });
		const data = result || {};
		const preferenceId = data.id || (data.body && data.body.id) || null;
		const initPoint = String(accessToken).startsWith('TEST-')
			? (data.sandbox_init_point || data.init_point)
			: (data.init_point || data.sandbox_init_point);

		if (!initPoint) throw new Error('Mercado Pago não retornou o link de pagamento.');

		if (preferenceId) {
			await pool.query(`UPDATE payments SET preference_id = $1 WHERE access_token = $2`, [String(preferenceId), token]);
		}

		return res.json({ success: true, init_point: initPoint, preference_id: preferenceId });
	} catch (err) {
		console.error('Erro ao criar preferência no checkout:', err.message || err);
		if (err.response && err.response.data) {
			console.dir(err.response.data, { depth: null });
		} else if (err.cause) {
			console.dir(err.cause, { depth: null });
		}
		return res.status(500).json({ error: err.message || 'Não foi possível iniciar o pagamento com cartão.' });
	}
});

// GET /checkout/retorno/:token - retorno do Checkout Pro (cartão)
app.get('/checkout/retorno/:token', async (req, res) => {
	const { token } = req.params;
	let status = String(req.query.status || req.query.collection_status || 'pending').toLowerCase();
	const paymentId = req.query.payment_id || req.query.collection_id || '';

	try {
		const { rows } = await pool.query(`SELECT * FROM payments WHERE access_token = $1`, [token]);
		const row = rows[0];
		if (!row) return res.status(404).send('Pedido não encontrado');
		if (row.status === 'paid') return res.redirect(`/acesso/${token}`);

		// Reconciliação direta com o Mercado Pago (fallback caso o webhook atrase)
		if (paymentId) {
			try {
				const paymentClient = getPaymentInstance(process.env.MP_ACCESS_TOKEN);
				const details = await paymentClient.get({ id: String(paymentId) });
				const d = (details && details.body) ? details.body : details;
				const extRef = d && d.external_reference;
				const mpStatus = (d && d.status) || status;
				status = String(mpStatus).toLowerCase();

				if (extRef === token) {
					// Não marca como pago aqui: handlePaymentApproved precisa ver o status anterior
					// para liberar o acesso e disparar o e-mail uma única vez.
					await pool.query(
						`UPDATE payments SET payment_id = $1, payment_method = 'card',
						 status = CASE WHEN $2::text IN ('approved', 'paid') THEN status ELSE $2::text END
						 WHERE access_token = $3`,
						[String(paymentId), status, token]
					);
					if (status === 'approved' || status === 'paid') {
						await handlePaymentApproved(String(paymentId));
					}
				}
			} catch (e) {
				console.error('Erro ao reconciliar pagamento no retorno:', e.message || e);
			}
		}

		const { rows: updated } = await pool.query(`SELECT status FROM payments WHERE access_token = $1`, [token]);
		if (updated[0] && updated[0].status === 'paid') return res.redirect(`/acesso/${token}`);

		return res.render('checkout_return', { token, status, hidePromoGift: true });
	} catch (err) {
		console.error('Erro no retorno do checkout:', err);
		return res.status(500).send('Erro ao verificar o pagamento.');
	}
});

// GET /status-token/:token - status do pedido (usado pelo checkout e pela página de retorno)
app.get('/status-token/:token', async (req, res) => {
	try {
		const { rows } = await pool.query(
			`SELECT status, payment_id FROM payments WHERE access_token = $1`,
			[req.params.token]
		);
		const row = rows[0];
		if (!row) return res.status(404).json({ error: 'Pedido não encontrado' });
		return res.json({ status: row.status, payment_id: row.payment_id });
	} catch (err) {
		return res.status(500).json({ error: 'Erro ao consultar status.' });
	}
});

// POST /checkout/card/:token - Cria pagamento de Cartão de Crédito no Mercado Pago via AJAX
app.post('/checkout/card/:token', async (req, res) => {
	try {
		const { token } = req.params;
		const {
			token: cardTokenId,
			installments,
			cpf,
			cardBrand
		} = req.body;

		const { rows } = await pool.query(
			`SELECT * FROM payments WHERE access_token = $1`,
			[token]
		);
		const row = rows[0];
		if (!row) return res.status(404).json({ error: 'Checkout não encontrado' });

		const amount = row.amount / 100;

		// Cria o pagamento no Mercado Pago
		const transactionAmount = Number(amount.toFixed(2));
		const idempotency = crypto.randomUUID();

		const requestBody = {
			transaction_amount: transactionAmount,
			token: cardTokenId,
			description: row.description || 'Cartão ComprasLivre',
			installments: parseInt(installments),
			payment_method_id: cardBrand,
			binary_mode: false,
			payer: {
				email: row.email,
				identification: {
					type: 'CPF',
					number: cpf.replace(/\D/g, '')
				}
			}
		};

		if (process.env.BASE_URL_PUBLICA) {
			requestBody.notification_url = `${process.env.BASE_URL_PUBLICA.replace(/\/$/, '')}/webhook/mercadopago`;
		}

		console.log('Criando pagamento no cartão (Mercado Pago)...', { description: requestBody.description, amount: transactionAmount, cardBrand });
		const paymentClient = getPaymentInstance(process.env.MP_ACCESS_TOKEN);
		const createResp = await paymentClient.create({ body: requestBody }, { idempotencyKey: idempotency });

		const mp = createResp || {};
		const paymentId = mp.id || (mp.body && mp.body.id);
		const status = mp.status || (mp.body && mp.body.status);

		if (!paymentId) {
			throw new Error('Falha ao processar pagamento com cartão no Mercado Pago.');
		}

		// Atualiza banco de dados local
		await pool.query(
			`UPDATE payments SET payment_id = $1, payment_method = 'credit_card' WHERE access_token = $2`,
			[paymentId.toString(), token]
		);

		// Se o status retornado for aprovado/autorizado, marca como pago imediatamente e finaliza
		if (status === 'approved' || status === 'authorized') {
			await handlePaymentApproved(paymentId.toString());
			return res.json({
				success: true,
				status: 'paid',
				acesso_url: `/acesso/${token}`
			});
		} else if (status === 'in_process') {
			return res.json({
				success: false,
				status: 'pending',
				message: 'O pagamento está em análise pelo Mercado Pago. Assim que for aprovado, seu acesso será liberado.'
			});
		} else {
			return res.json({
				success: false,
				status: status || 'rejected',
				message: 'O pagamento foi recusado. Por favor, verifique os dados do cartão ou tente outro cartão.'
			});
		}
	} catch (err) {
		console.error('Erro ao processar cartão no checkout:', err.message || err);
		if (err.response && err.response.data) {
			console.log('--- ERRO DETALHADO DO MERCADO PAGO ---');
			console.dir(err.response.data, { depth: null });
			console.log('--------------------------------------');
		} else if (err.cause) {
			console.dir(err.cause, { depth: null });
		}
		return res.status(500).json({ error: err.message || 'Erro ao processar pagamento' });
	}
});


// Rota do funil (Upsell ou Tutorial)
app.get('/funil/:token', async (req, res) => {
	try {
		const { token } = req.params;
		const { rows } = await pool.query(
			`SELECT payment_id, status, email, whatsapp, product_name, product_id FROM payments WHERE access_token=$1`,
			[token]
		);
		const row = rows[0];
		if (!row) return res.status(404).send('Token inválido');
		if (row.status !== 'paid') return res.status(402).send('Pagamento ainda não confirmado');

		// Acha o produto comprado
		const activeProducts = await getActiveProducts();
		let product = activeProducts.find(p => p.id === row.product_id);
		if (!product) {
			product = activeProducts.find(p => p.name === row.product_name || (row.description && row.description.includes(p.name)));
		}

		if (product && product.upsell) {
			const upsellProduct = activeProducts.find(p => p.id === product.upsell);
			if (upsellProduct) {
				return res.render('upsell', { token, upsellProduct, product, email: row.email, whatsapp: row.whatsapp });
			}
		}

		// Se não tem upsell, joga pro tutorial
		return res.redirect(`/tutorial/${product.id}`);
	} catch (err) {
		return res.status(500).send('Erro ao carregar página de funil.');
	}
});

// Tutorial route (Pública)
app.get('/tutorial/:id', async (req, res) => {
	try {
		const { id } = req.params;
		const activeProducts = await getActiveProducts();
		const product = activeProducts.find(p => p.id === id);

		if (!product) return res.status(404).send('Produto ou tutorial não encontrado');

		return res.render('tutorial', { product, products: activeProducts });
	} catch (err) {
		return res.status(500).send('Erro ao carregar tutorial.');
	}
});

// POST /checkout - cria pagamento PIX externo/manual
app.post('/checkout', async (req, res) => {
	try {
		const { amount, description = 'PIX', targetUrl, payer } = req.body || {};
		if (!amount || !targetUrl) {
			return res.status(400).json({ error: 'amount e targetUrl são obrigatórios.' });
		}
		// amount em centavos (BRL) → Mercado Pago espera número decimal
		const transactionAmount = Number((amount).toFixed(2));

		const idempotency = crypto.randomUUID();
		// Monta payer: usa fornecido no body ou fallback de sandbox
		const payerPayload =
			(payer && typeof payer === 'object')
				? payer
				: {
					email: process.env.MP_PAYER_EMAIL || 'test_user_123456@testuser.com',
					first_name: 'Test',
					last_name: 'User',
					identification: {
						type: 'CPF',
						number: '19119119100' // CPF de teste do MP
					}
				};

		const requestBody = {
			transaction_amount: transactionAmount,
			payment_method_id: 'pix',
			description,
			payer: payerPayload
		};

		// Se tiver uma base pública, define notification_url
		if (getPublicBase(req)) {
			requestBody.notification_url = `${getPublicBase(req)}/webhook/mercadopago`;
		}

		const paymentClient = getPaymentInstance(process.env.MP_ACCESS_TOKEN);
		const createResp = await paymentClient.create({ body: requestBody }, { idempotencyKey: idempotency });

		const mp = createResp || {};
		const paymentId = mp.id || (mp.body && mp.body.id);
		const pix = (mp.point_of_interaction && mp.point_of_interaction.transaction_data) ||
			(mp.body && mp.body.point_of_interaction && mp.body.point_of_interaction.transaction_data) ||
			{};

		const qrCode = pix.qr_code;
		const qrCodeBase64 = pix.qr_code_base64;

		if (!paymentId || !qrCode) {
			return res.status(500).json({ error: 'Falha ao gerar PIX.' });
		}

		const accessToken = generateAccessToken();
		await pool.query(
			`INSERT INTO payments (payment_id, amount, description, target_url, access_token, status, store_slug)
			 VALUES ($1, $2, $3, $4, $5, 'pending', $6)`,
			[paymentId.toString(), Math.round(transactionAmount * 100), description, targetUrl, accessToken, getAttributionSlug(req)]
		);

		return res.json({
			payment_id: paymentId,
			qr_code: qrCode,
			qr_code_base64: qrCodeBase64, // pode exibir diretamente em <img src="data:image/png;base64,..." />
			token_de_acesso: accessToken,
			status_url: `/status/${paymentId}`,
			acesso_url: `/acesso/${accessToken}`
		});
	} catch (err) {
		// Extrai detalhes úteis do erro do SDK do Mercado Pago
		const status = err && (err.status || err.statusCode);
		const message =
			(err && err.message) ||
			(err && err.cause && err.cause[0] && (err.cause[0].description || err.cause[0].message)) ||
			'Erro desconhecido';
		const cause = err && err.cause ? err.cause : undefined;
		console.error('Erro /checkout:', { status, message, cause });
		return res.status(500).json({
			error: 'Erro ao criar pagamento.',
			details: { status, message }
		});
	}
});

// POST /webhook/mercadopago - recebe eventos e confirma status
app.post('/webhook/mercadopago', async (req, res) => {
	try {
		console.log('Recebendo webhook do Mercado Pago...', req.body);
		const body = req.body || {};
		const topic = body.topic || body.type;
		let id = body.data && body.data.id ? body.data.id : body.id;

		// Caso venha via querystring (?type=payment&id=123)
		if (!id && req.query && (req.query.id || req.query['data.id'])) {
			id = req.query.id || req.query['data.id'];
		}

		const isPaymentTopic = topic === 'payment' || topic === 'payments' || topic === 'transaction';
		if (isPaymentTopic && id) {
			const paymentId = String(id);
			let paymentRows = (await pool.query(
				'SELECT access_token, store_slug, status FROM payments WHERE payment_id = $1',
				[paymentId]
			)).rows;

			// Todos os pagamentos pertencem ao token do dono da plataforma
			const paymentClient = getPaymentInstance(process.env.MP_ACCESS_TOKEN);
			const details = await paymentClient.get({ id: paymentId });
			const detail = (details && details.body) ? details.body : details;
			const status = (detail && detail.status) || '';
			const externalReference = detail && detail.external_reference;
			const methodId = (detail && detail.payment_method_id) || '';

			// Checkout Pro: o pagamento chega sem vínculo local; vinculamos pelo external_reference
			if (paymentRows.length === 0 && externalReference) {
				const { rows: refRows } = await pool.query(
					'SELECT access_token FROM payments WHERE access_token = $1',
					[externalReference]
				);
				if (refRows.length > 0) {
					await pool.query(
						`UPDATE payments SET payment_id = $1, payment_method = $2 WHERE access_token = $3`,
						[paymentId, methodId === 'pix' ? 'pix' : 'card', externalReference]
					);
					paymentRows = [{ access_token: externalReference }];
				}
			}

			if (status === 'approved' && paymentRows.length > 0) {
				await handlePaymentApproved(paymentId);
			} else if (['rejected', 'cancelled', 'canceled', 'refunded', 'charged_back'].includes(status) && paymentRows.length > 0) {
				await pool.query(
					`UPDATE payments SET status = $1 WHERE payment_id = $2`,
					[status === 'canceled' ? 'cancelled' : status, paymentId]
				);
			}
		}

		// Responder 200 rapidamente evita reentregas excessivas
		return res.status(200).json({ received: true });
	} catch (err) {
		console.error('Erro webhook:', err);
		// Mesmo em erro, responda 200 para evitar loop
		return res.status(200).json({ received: true });
	}
});

// POST /webhook/cakto - recebe eventos de compra aprovada da Cakto
app.post('/webhook/cakto', async (req, res) => {
	try {
		console.log('--- WEBHOOK CAKTO RECEBIDO ---');
		console.dir(req.body, { depth: null });

		const { event, data, secret } = req.body || {};

		const eventName = (event || req.body?.event_name || req.body?.type || '').toLowerCase();
		if (eventName !== 'purchase_approved' && eventName !== 'compra_aprovada' && eventName !== 'paid' && eventName !== 'approved') {
			console.log(`Webhook Cakto: evento "${event}" ignorado.`);
			return res.status(200).send('Evento ignorado');
		}

		const email = (data?.customer?.email || req.body?.customer?.email || '').trim().toLowerCase();
		if (!email) {
			console.error('Webhook Cakto: Email do cliente não encontrado no payload');
			return res.status(400).send('Email do cliente nao encontrado');
		}

		// 1. Tentar encontrar um pagamento pendente para este email no banco (case insensitive)
		const { rows: payments } = await pool.query(
			`SELECT * FROM payments WHERE LOWER(TRIM(email)) = $1 AND status = 'pending' ORDER BY created_at DESC LIMIT 1`,
			[email]
		);

		const caktoId = (data?.id || req.body?.id || `cakto_${Date.now()}`).toString();

		if (payments.length > 0) {
			const payment = payments[0];
			console.log(`Webhook Cakto: pagamento pendente encontrado para o email ${email}. Aprovando...`);
			
			await pool.query(
				`UPDATE payments SET payment_id = $1, payment_method = 'cakto_card' WHERE id = $2`,
				[caktoId, payment.id]
			);

			await handlePaymentApproved(caktoId);
		} else {
			console.log(`Webhook Cakto: nenhum pagamento pendente encontrado para ${email}. Criando registro dinâmico...`);
			
			// Encontrar o produto correspondente a partir do nome
			let productName = (
				data?.product?.name || 
				data?.offer?.name || 
				data?.products?.[0]?.name || 
				req.body?.product?.name || 
				req.body?.offer?.name || 
				''
			).trim();

			const activeProducts = await getActiveProducts();
			let product = null;

			if (productName) {
				// Prioriza match exato pelo nome completo do produto
				product = activeProducts.find(p => 
					productName.toLowerCase() === p.name.toLowerCase() ||
					productName.toLowerCase().includes(p.name.toLowerCase()) || 
					p.name.toLowerCase().includes(productName.toLowerCase())
				);
			}

			if (product) {
				const accessToken = generateAccessToken();
				const finalTarget = `/funil/${accessToken}`;

				// Insere o pagamento inicialmente como 'pending' para que handlePaymentApproved processe o envio do e-mail e os logs de venda
				await pool.query(
					`INSERT INTO payments (payment_id, amount, description, target_url, access_token, status, email, product_url, whatsapp, product_name, payment_method, store_slug, product_id)
					 VALUES ($1, $2, $3, $4, $5, 'pending', $6, $7, $8, $9, 'cakto_card', $10, $11)
					 ON CONFLICT (payment_id) DO UPDATE SET payment_method = 'cakto_card'`,
					[
						caktoId, 
						data?.amount ? Math.round(Number(data.amount) * 100) : Math.round(product.price * 100), 
						product.name, 
						finalTarget, 
						accessToken, 
						email, 
						product.urlProduto || null, 
						(data?.customer && data.customer.phone) || null, 
						product.name, 
						'teclivre', 
						product.id
					]
				);

				await handlePaymentApproved(caktoId);
			} else {
				console.error(`Webhook Cakto: Nao foi possivel mapear o produto correspondente para "${productName}"`);
				return res.status(400).send('Produto nao mapeado');
			}
		}

		return res.status(200).send('OK');
	} catch (err) {
		console.error('Erro no webhook da Cakto:', err);
		return res.status(500).send('Erro interno');
	}
});



// GET /status/:payment_id - consulta status salvo
app.get('/status/:payment_id', async (req, res) => {
	try {
		const { payment_id } = req.params;
		const { rows } = await pool.query(
			`SELECT payment_id, status, created_at, paid_at FROM payments WHERE payment_id=$1`,
			[payment_id]
		);
		const row = rows[0];
		if (!row) return res.status(404).json({ error: 'Pagamento não encontrado' });
		return res.json(row);
	} catch (err) {
		return res.status(500).json({ error: 'Erro ao consultar status.' });
	}
});

app.get('/acesso/:token', async (req, res) => {
	try {
		const { token } = req.params;
		const { rows } = await pool.query(
			`SELECT target_url, status FROM payments WHERE access_token=$1`,
			[token]
		);
		const row = rows[0];
		if (!row) return res.status(404).send('Token inválido');
		if (row.status !== 'paid') return res.status(402).send('Pagamento ainda não confirmado');
		// Redireciona para o link específico
		return res.redirect(row.target_url);
	} catch (err) {
		return res.status(500).send('Erro ao processar acesso.');
	}
});

const PORT = process.env.PORT || 3002;
initSchema()
	.then(() => {
		app.listen(PORT, () => {
			console.log(`Servidor rodando na porta ${PORT}`);
		});
	})
	.catch(err => {
		console.error('Erro ao inicializar schema Postgres:', err);
		process.exit(1);
	});