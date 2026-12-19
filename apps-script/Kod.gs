/**
 * Gönüç Ofis 2.0 · dijital ofis platformu (Google Apps Script web uygulaması)
 *
 * - doGet: platform sayfasını (Index.html) sunar.
 * - askAgent: masa penceresindeki soruyu Claude API'ye iletir.
 *   API anahtarı yalnızca Komut dosyası özelliklerinde durur (CLAUDE_API_KEY).
 *   Sayfaya veya bu dosyaya anahtar yazmayın.
 */

var DEFAULT_MODEL = 'claude-sonnet-5-5';
var MAX_PER_MINUTE = 30;   // dakikada en fazla soru (tüm kullanıcılar toplamı)
var MAX_PER_DAY = 500;     // günde en fazla soru

/**
 * Giriş: önce erişim listesi kontrolü, sonra yönlendirme sayfası (Giris).
 * ?sayfa=ofis ile Dijital Ofis (Index) açılır.
 */
function doGet(e) {
  if (!isAllowed_()) {
    return HtmlService.createHtmlOutput('<p style="font:16px sans-serif;padding:24px">Bu platforma erişiminiz yok. Gönüç Grup yöneticinizden erişim isteyin.</p>')
      .setTitle('Gönüç Group');
  }
  var sayfa = (e && e.parameter && e.parameter.sayfa) || '';
  if (sayfa === 'ofis') {
    return HtmlService.createHtmlOutputFromFile('Index')
      .setTitle('Gönüç Ofis 2.0')
      .addMetaTag('viewport', 'width=device-width, initial-scale=1')
      .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
  }
  var t = HtmlService.createTemplateFromFile('Giris');
  t.email = Session.getActiveUser().getEmail();
  t.ofisUrl = 'https://www.gonucgroup.com/dijitalofis/';
  t.ihaleUrl = 'https://platform.gonucgroup.com/';
  return t.evaluate()
    .setTitle('Gönüç Group · Platform')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/**
 * Sayfadan çağrılır: google.script.run.askAgent(system, messages)
 * system: agent'ın rol talimatı (metin)
 * messages: [{role:'user'|'assistant', content:'...'}]
 * Dönüş: agent'ın cevabı (metin)
 */
function askAgent(system, messages) {
  var props = PropertiesService.getScriptProperties();
  var key = props.getProperty('CLAUDE_API_KEY');
  if (!isAllowed_()) throw new Error('Bu platforma erişiminiz yok.');
  if (!key) throw new Error('CLAUDE_API_KEY tanımlı değil (Proje ayarları > Komut dosyası özellikleri).');
  checkLimits_();

  var msgs = (Array.isArray(messages) ? messages : []).slice(-10).map(function (m) {
    return {
      role: m && m.role === 'assistant' ? 'assistant' : 'user',
      content: String((m && m.content) || '').slice(0, 2000)
    };
  }).filter(function (m) { return m.content; });
  if (!msgs.length || msgs[msgs.length - 1].role !== 'user') throw new Error('Soru boş.');

  var res = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    payload: JSON.stringify({
      model: props.getProperty('CLAUDE_MODEL') || DEFAULT_MODEL,
      max_tokens: 400,
      system: String(system || '').slice(0, 12000),
      messages: msgs
    }),
    muteHttpExceptions: true
  });

  var code = res.getResponseCode();
  var body = JSON.parse(res.getContentText() || '{}');
  if (code !== 200) {
    console.error('Claude API hatası', code, res.getContentText());
    throw new Error('Agent şu an cevap veremiyor (' + code + ').');
  }
  return (body.content || []).map(function (b) { return b.text || ''; }).join('').trim();
}

/**
 * Erişim listesi: Proje ayarları > Komut dosyası özellikleri > ALLOWED_EMAILS
 * (virgülle ayrılmış e-postalar). Listede olmayan platformu açamaz ve soru soramaz.
 */
function isAllowed_() {
  var email = String(Session.getActiveUser().getEmail() || '').trim().toLowerCase();
  if (!email) return false;
  var list = String(PropertiesService.getScriptProperties().getProperty('ALLOWED_EMAILS') || '')
    .toLowerCase().split(/[\s,;]+/).filter(String);
  return list.indexOf(email) !== -1;
}

/** Basit kullanım sınırı: dakika ve gün toplamı. */
function checkLimits_() {
  var lock = LockService.getScriptLock();
  lock.waitLock(5000);
  try {
    var cache = CacheService.getScriptCache();
    var now = new Date();
    var mKey = 'm' + Utilities.formatDate(now, 'Etc/UTC', 'yyyyMMddHHmm');
    var dKey = 'd' + Utilities.formatDate(now, 'Europe/Istanbul', 'yyyyMMdd');
    var m = Number(cache.get(mKey) || 0), d = Number(cache.get(dKey) || 0);
    if (m >= MAX_PER_MINUTE || d >= MAX_PER_DAY) throw new Error('Soru sınırına ulaşıldı, biraz sonra tekrar deneyin.');
    cache.put(mKey, String(m + 1), 120);
    cache.put(dKey, String(d + 1), 21600); // önbellek en fazla 6 saat tutar
  } finally {
    lock.releaseLock();
  }
}

/** Kurulumdan sonra editörde bir kez çalıştırın: izin verir ve bağlantıyı dener. */
function testAgent() {
  var t = askAgent('Sen bir test agentısın. Türkçe tek cümle cevap ver.', [{ role: 'user', content: 'Merhaba, çalışıyor musun?' }]);
  console.log(t);
}

/* =====================================================================
 * GERÇEK PROJE AKIŞI
 * Proje klasörü: Drive'da "Gönüç Ofis · Projeler / <proje adı>"
 *   durum.json  : işlerin durumu, notlar, olay akışı
 *   metinler/   : işveren dosyalarından okunan metinler
 *   ciktilar/   : her agent'ın çıktısı (.md), sürüm sürüm
 * Agent hazırlar, insan onaylar: her çıktı "Kontrolde" bekler,
 * onaylanınca bağlı işler açılır; geri gönderilirse notla yeniden çalışır.
 * ===================================================================== */

var PROJE_KOK_ADI = 'Gönüç Ofis · Projeler';
var DAPI = 'https://www.googleapis.com/drive/v3/files/';
var DOSYA_METIN_SINIRI = 60000;     // bir dosyadan alınan en fazla karakter
var KAYNAK_METIN_SINIRI = 60000;    // agent'a verilen toplam kaynak metin (Komut dosyası özelliği KAYNAK_SINIRI ile büyütülebilir)
var AJAN_MAX_TOKEN = 6000;

function guard_() { if (!isAllowed_()) throw new Error('Bu işlem için yetkiniz yok.'); }
function simdi_() { return Utilities.formatDate(new Date(), 'Europe/Istanbul', 'dd.MM.yyyy HH:mm'); }
function kim_() { return String(Session.getActiveUser().getEmail() || ''); }

function kokKlasor_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('PROJE_KLASOR_ID');
  if (id) { try { var f = DriveApp.getFolderById(id); if (!f.isTrashed()) return f; } catch (e) {} }
  var it = DriveApp.getFoldersByName(PROJE_KOK_ADI);
  var k = it.hasNext() ? it.next() : DriveApp.createFolder(PROJE_KOK_ADI);
  props.setProperty('PROJE_KLASOR_ID', k.getId());
  return k;
}
function altKlasor_(ust, ad) { var it = ust.getFoldersByName(ad); return it.hasNext() ? it.next() : ust.createFolder(ad); }
function dosyaYaz_(klasor, ad, metin, mime) {
  var it = klasor.getFilesByName(ad);
  if (it.hasNext()) { var f = it.next(); f.setContent(metin); return f; }
  return klasor.createFile(ad, metin, mime || MimeType.PLAIN_TEXT);
}
function dosyaOkuAd_(klasor, ad) { var it = klasor.getFilesByName(ad); return it.hasNext() ? it.next().getBlob().getDataAsString() : ''; }

function durumOku_(pid) { return JSON.parse(dosyaOkuAd_(DriveApp.getFolderById(pid), 'durum.json') || '{}'); }
function durumYaz_(pid, d) { dosyaYaz_(DriveApp.getFolderById(pid), 'durum.json', JSON.stringify(d), 'application/json'); }
function degistir_(pid, fn) {
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try { var d = durumOku_(pid); fn(d); d.log = (d.log || []).slice(0, 200); durumYaz_(pid, d); return d; }
  finally { lock.releaseLock(); }
}
function olay_(d, metin) { (d.log = d.log || []).unshift([simdi_(), metin]); }

function driveIdAl_(url) {
  var s = String(url || '').trim();
  var m = s.match(/\/folders\/([a-zA-Z0-9_-]{10,})/) || s.match(/\/d\/([a-zA-Z0-9_-]{10,})/) ||
          s.match(/[?&]id=([a-zA-Z0-9_-]{10,})/) || s.match(/^([a-zA-Z0-9_-]{20,})$/);
  if (!m) throw new Error('Drive linki tanınmadı. Klasör veya dosya linkini yapıştırın.');
  return m[1];
}
function api_(method, url, body) {
  var o = { method: method, headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true };
  if (body) { o.contentType = 'application/json'; o.payload = JSON.stringify(body); }
  var r = UrlFetchApp.fetch(url, o);
  if (r.getResponseCode() >= 300) throw new Error('Drive ' + r.getResponseCode() + ': ' + r.getContentText().slice(0, 200));
  return r;
}

/* ---------- proje listesi ve açma ---------- */
/** Görev listesinde gösterilen kısa durum: çalışıyor / onay bekliyor / bitti / bekliyor. Yalnızca okur. */
function gorevDurumu_(d) {
  var js = Object.keys(d.j || {}).map(function (k) { return (d.j[k] || {}).st; });
  if (!js.length) return '';
  if (js.indexOf('c') >= 0) return 'çalışıyor';
  if (js.indexOf('k') >= 0) return 'onay bekliyor';
  if (js.every(function (x) { return x === 't' || x === 'x'; })) return 'bitti';
  return d.okumaBitti ? 'bekliyor' : 'belgeler okunuyor';
}
function projeListesi() {
  guard_();
  var it = kokKlasor_().getFolders(), out = [];
  while (it.hasNext()) {
    var f = it.next();
    try { var d = JSON.parse(dosyaOkuAd_(f, 'durum.json') || 'null'); if (d) out.push({ id: f.getId(), ad: d.ad, tarih: d.tarih, url: f.getUrl(), durum: gorevDurumu_(d) }); } catch (e) {}
  }
  return out.sort(function (a, b) { return a.tarih < b.tarih ? 1 : -1; });
}
function projeDurumu(pid) { guard_(); var d = durumOku_(pid); d.klasorUrl = DriveApp.getFolderById(pid).getUrl(); return d; }

/** Yeni proje: Drive linkindeki dosyaları listeler (okuma ayrı ayrı yapılır). */
function projeOlustur(ad, url, isler, ekler) {
  guard_();
  ad = String(ad || '').trim().slice(0, 120); if (!ad) throw new Error('Proje adı yazın.');
  var id = driveIdAl_(url), dosyalar = [];
  var topla = function (klasor, yol, derinlik) {
    var fi = klasor.getFiles();
    while (fi.hasNext() && dosyalar.length < 80) { var f = fi.next(); dosyalar.push({ id: f.getId(), ad: yol + f.getName(), mt: f.getMimeType(), boy: f.getSize(), durum: 'bekliyor' }); }
    if (derinlik < 3) { var ki = klasor.getFolders(); while (ki.hasNext()) { var k = ki.next(); topla(k, yol + k.getName() + '/', derinlik + 1); } }
  };
  try { topla(DriveApp.getFolderById(id), '', 0); }
  catch (e) { var f = DriveApp.getFileById(id); dosyalar.push({ id: f.getId(), ad: f.getName(), mt: f.getMimeType(), boy: f.getSize(), durum: 'bekliyor' }); }
  String(ekler || '').split(/[\s,]+/).filter(String).forEach(function (u) {
    var eid = driveIdAl_(u);
    try { var ef = DriveApp.getFileById(eid); dosyalar.push({ id: ef.getId(), ad: 'Ortak/' + ef.getName(), mt: ef.getMimeType(), boy: ef.getSize(), durum: 'bekliyor' }); }
    catch (e) { var ek = DriveApp.getFolderById(eid); topla(ek, 'Ortak/' + ek.getName() + '/', 1); }
  });
  if (!dosyalar.length) throw new Error('Linkte dosya bulunamadı.');

  var klasor = kokKlasor_().createFolder(ad + ' · ' + simdi_().replace(/[:.]/g, '-'));
  altKlasor_(klasor, 'metinler'); altKlasor_(klasor, 'ciktilar');
  var j = {};
  (isler || []).forEach(function (a) { j[a] = { st: 'b', surum: 0, notlar: [] }; });
  var d = { ad: ad, url: url, kaynakId: id, olusturan: kim_(), tarih: simdi_(), dosyalar: dosyalar, j: j, log: [] };
  olay_(d, 'İş Geliştirme: "' + ad + '" projesi alındı, ' + dosyalar.length + ' dosya bulundu (' + kim_() + ').');
  durumYaz_(klasor.getId(), d);
  return klasor.getId();
}

/** Bir işveren dosyasını metne çevirir ve metinler/ klasörüne yazar. */
function dosyaOku(pid, fid) {
  guard_();
  var klasor = DriveApp.getFolderById(pid), f = DriveApp.getFileById(fid), metin = null, not = '';
  try { metin = dosyaMetni_(f, klasor); } catch (e) { not = String(e.message || e).slice(0, 200); }
  if (metin) {
    metin = metin.replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim();
    if (metin.length > DOSYA_METIN_SINIRI) { metin = metin.slice(0, DOSYA_METIN_SINIRI); not = 'ilk ' + DOSYA_METIN_SINIRI + ' karakter alındı'; }
    dosyaYaz_(altKlasor_(klasor, 'metinler'), fid + '.txt', metin);
  }
  var d = degistir_(pid, function (d) {
    d.dosyalar.forEach(function (x) {
      if (x.id !== fid) return;
      x.durum = metin ? 'okundu' : (not ? 'hata' : 'atlandi'); x.karakter = metin ? metin.length : 0; x.ox = 1;
      x.not = not || (metin ? '' : 'Bu dosya türü okunamıyor (çizim veya arşiv olabilir).');
    });
    if (d.dosyalar.every(function (x) { return x.durum !== 'bekliyor'; }) && !d.okumaBitti) {
      d.okumaBitti = 1;
      var n = d.dosyalar.filter(function (x) { return x.durum === 'okundu'; }).length;
      olay_(d, 'Evrak alım: ' + n + ' / ' + d.dosyalar.length + ' dosya okundu. Evrak ve özet işi başlayabilir.');
    }
  });
  return d;
}

function dosyaMetni_(file, projeKlasor) {
  var mt = file.getMimeType(), id = file.getId();
  if (mt === MimeType.GOOGLE_DOCS || mt === MimeType.GOOGLE_SLIDES) return api_('get', DAPI + id + '/export?mimeType=text/plain').getContentText();
  if (mt === MimeType.GOOGLE_SHEETS) return tabloMetni_(id);
  // Not: Office dosyalarının türünde de "openxmlformats" geçer; onlar zip'tir, düz metin değildir.
  if (/^text\/|^application\/(json|xml)$|csv/.test(mt)) return file.getBlob().getDataAsString();
  if (/dwg|dxf/i.test(mt) || /\.(dwg|dxf)$/i.test(file.getName())) return null;
  var hedef = null;
  if (mt === MimeType.PDF || /^image\//.test(mt) || /wordprocessing|msword|rtf|opendocument\.text/.test(mt)) hedef = 'application/vnd.google-apps.document';
  else if (/spreadsheet|ms-excel|opendocument\.spreadsheet/.test(mt)) hedef = 'application/vnd.google-apps.spreadsheet';
  if (!hedef) return null;
  var metin = '';
  try {
    var kopya = JSON.parse(api_('post', DAPI + id + '/copy?fields=id&ocrLanguage=tr', { name: 'gonuc-gecici', mimeType: hedef, parents: [projeKlasor.getId()] }).getContentText());
    try { metin = hedef.indexOf('document') > 0 ? api_('get', DAPI + kopya.id + '/export?mimeType=text/plain').getContentText() : tabloMetni_(kopya.id); }
    finally { try { api_('delete', DAPI + kopya.id); } catch (e) {} }
  } catch (e) { if (mt !== MimeType.PDF) throw e; }
  // Taranmış veya çizim ağırlıklı PDF'te metin azsa Claude belgeyi kendisi okur.
  if (mt === MimeType.PDF && metin.replace(/\s/g, '').length < 300 && file.getSize() < 3 * 1024 * 1024) {
    metin = claudePdfOku_(file);
  }
  return metin;
}
function tabloMetni_(id) {
  // Sheets API gerektirmez: tabloyu HTML zip olarak dışa aktarır, her sayfayı satır satır metne çevirir.
  var zip = api_('get', DAPI + id + '/export?mimeType=application/zip').getBlob();
  zip.setContentType('application/zip');
  return Utilities.unzip(zip).filter(function (b) { return /\.html?$/i.test(b.getName()); }).slice(0, 15).map(function (b) {
    var h = b.getDataAsString('UTF-8');
    var satirlar = (h.match(/<tr[\s\S]*?<\/tr>/gi) || []).map(function (tr) {
      return (tr.match(/<t[dh][\s\S]*?<\/t[dh]>/gi) || []).map(function (td) {
        return td.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
      }).join('\t').replace(/\t+$/, '');
    }).filter(function (s) { return s.replace(/\t/g, '').trim(); });
    return '### Sayfa: ' + b.getName().replace(/\.html?$/i, '') + '\n' + satirlar.join('\n');
  }).join('\n\n');
}
/** Okunamayan dosyaları yeniden okuma sırasına koyar. */
function hatalilariYenidenOku(pid) {
  guard_();
  return degistir_(pid, function (d) {
    var n = 0; d.dosyalar.forEach(function (x) {
      // Hatalılar ve eski sürümde yanlış okunan Word/Excel (openxml) dosyaları yeniden okunur.
      if (x.durum === 'hata' || (x.durum === 'okundu' && !x.ox && /openxmlformats/.test(x.mt || ''))) { x.durum = 'bekliyor'; x.not = ''; n++; }
    });
    if (n) { d.okumaBitti = 0; olay_(d, n + ' dosya yeniden okunacak.'); }
  });
}
function claudePdfOku_(file) {
  var b64 = Utilities.base64Encode(file.getBlob().getBytes());
  return claude_('Sen bir inşaat ihale dosyası okuyucususun. Belgedeki bilgiyi eksiksiz ve düzenli metne çevir.', [{
    role: 'user', content: [
      { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: b64 } },
      { type: 'text', text: 'Bu belgenin içeriğini Türkçe düz metin olarak çıkar: başlıklar, tüm şartlar, tarihler, tutarlar, tablolar (satır satır), pafta adları ve ölçüler. Yorum ekleme.' }
    ]
  }], 8000);
}

/* ---------- Claude çağrısı ---------- */
function claude_(system, messages, maxTokens) {
  var props = PropertiesService.getScriptProperties();
  var key = props.getProperty('CLAUDE_API_KEY');
  if (!key) throw new Error('CLAUDE_API_KEY tanımlı değil.');
  checkLimits_();
  var res, code, body;
  for (var deneme = 0; deneme < 3; deneme++) {
    res = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      payload: JSON.stringify({ model: props.getProperty('CLAUDE_MODEL') || DEFAULT_MODEL, max_tokens: maxTokens || AJAN_MAX_TOKEN, system: system, messages: messages })
    });
    code = res.getResponseCode(); body = JSON.parse(res.getContentText() || '{}');
    if (code !== 429 && code !== 529) break;
    Utilities.sleep(25000); // hız sınırı: biraz bekleyip yeniden dene
  }
  if (code !== 200) { console.error('Claude API hatası', code, res.getContentText()); throw new Error('Agent çalışamadı (' + code + '): ' + ((body.error && body.error.message) || '').slice(0, 160)); }
  return (body.content || []).map(function (b) { return b.text || ''; }).join('').trim();
}

/* ---------- agent çalıştırma ---------- */
function kaynakMetin_(pid, d) {
  var mk = altKlasor_(DriveApp.getFolderById(pid), 'metinler'), parca = [], top = 0;
  var SINIR = Number(PropertiesService.getScriptProperties().getProperty('KAYNAK_SINIRI')) || KAYNAK_METIN_SINIRI;
  d.dosyalar.forEach(function (x) {
    if (x.durum !== 'okundu' || top >= SINIR) return;
    var t = dosyaOkuAd_(mk, x.id + '.txt').slice(0, SINIR - top); top += t.length;
    parca.push('=== BELGE: ' + x.ad + ' ===\n' + t);
  });
  var okunmayan = d.dosyalar.filter(function (x) { return x.durum !== 'okundu'; }).map(function (x) { return x.ad; });
  return parca.join('\n\n') + (okunmayan.length ? '\n\n=== OKUNAMAYAN DOSYALAR (yalnız adları) ===\n' + okunmayan.join('\n') : '');
}
function cikti_(pid, ajan) {
  var c = altKlasor_(DriveApp.getFolderById(pid), 'ciktilar');
  return dosyaOkuAd_(c, ajan + '.md');
}
function ciktiGetir(pid, ajan) { guard_(); return cikti_(pid, ajan); }

/**
 * Bir agent'ı çalıştırır. tanim: {id,n,d,in,out,birim,dep:[{id,n}],kontrol}
 * Çıktı ciktilar/<id>.md dosyasına yazılır, iş "Kontrolde" olur.
 */
function ajanCalistir(pid, tanim) {
  guard_();
  var d = durumOku_(pid), id = tanim.id, is = d.j[id];
  if (!is) throw new Error('Bu iş projede yok.');
  if (is.st === 't') throw new Error('Bu iş zaten onaylandı.');
  if (!d.okumaBitti) throw new Error('Önce dosyaların okunması bitmeli.');
  var eksik = (tanim.dep || []).filter(function (x) { return x.id !== 'in' && d.j[x.id] && d.j[x.id].st !== 't' && d.j[x.id].st !== 'x'; });
  if (eksik.length && !is.dogrudan) throw new Error('Önce şu işler onaylanmalı: ' + eksik.map(function (x) { return x.n; }).join(', '));
  degistir_(pid, function (d) { d.j[id].st = 'c'; olay_(d, tanim.n + ' işe başladı.'); });

  try {
    var kaynak = kaynakMetin_(pid, d);
    var girdiler = (tanim.dep || []).filter(function (x) { return x.id !== 'in' && d.j[x.id] && d.j[x.id].st === 't'; })
      .map(function (x) { return '=== ' + x.n + ' ÇIKTISI (onaylı) ===\n' + cikti_(pid, x.id); });
    if (id !== 'evrak' && d.j.evrak && d.j.evrak.st === 't' && !(tanim.dep || []).some(function (x) { return x.id === 'evrak'; }))
      girdiler.unshift('=== Evrak alım ve özet ÇIKTISI (onaylı) ===\n' + cikti_(pid, 'evrak'));
    var notlar = (is.notlar || []).filter(function (n) { return n.tur !== 'onay' && n.tur !== 'gorev'; });
    var onceki = is.surum ? cikti_(pid, id) : '';

    var sistem = [
      { type: 'text', text: 'Gönüç Grup inşaat şirketinin Dijital Ofis 2.0 platformu. Proje: "' + d.ad + '". Aşağıda işverenden gelen ihale/proje dosyalarının metni var. Yalnızca bu belgelerdeki bilgiye dayan; belgede olmayan rakam, fiyat, miktar uydurma; bulamadığını "belgede yok" diye yaz ve soru olarak listele. Her önemli bilgide hangi belgeden geldiğini parantez içinde yaz.\n\n' + kaynak,
        cache_control: { type: 'ephemeral' } },
      { type: 'text', text: 'Senin rolün: "' + tanim.n + '" agent\'ı (' + tanim.birim + ' birimi). Görevin: ' + tanim.d + ' Girdilerin: ' + tanim.in + '. Teslim ettiğin: ' + tanim.out + '. Çıktını ' + tanim.kontrol + ' kontrol edip onaylayacak; karar insanındır.\n' +
        'Çıktıyı Türkçe, Markdown olarak yaz: kısa başlıklar, gerektiğinde tablo. Sonunda iki bölüm olsun: "## Eksik ve belirsizlikler" ve "## Sonraki masaya not". Gereksiz giriş cümlesi yazma.' +
        (tanim.ek ? '\n' + tanim.ek : '') }
    ];
    var bt = bilgiTabaniMetni_(id);
    if (bt) sistem.push({ type: 'text', text: 'ŞİRKETİN VERİ TABANI (Gönüç Grup ve partnerlerinin elindeki kaynaklar). Projede ihtiyaç çıkardığında bu listeyle eşleştir: hangisi bizde var, hangisi partnerde, hangisi kiralanmalı veya alınmalı. Eşleştirmede veri tabanındaki adı, kodu, sahibini ve kapasiteyi yaz.\n\n' + bt });
    var talep = [];
    if (is.talimat) talep.push((is.dogrudan ? 'Yöneticinin sana verdiği görev (öncelikli, bunu yap): ' : 'Koordinatörün bu iş için talimatı: ') + is.talimat);
    if (girdiler.length) talep.push(girdiler.join('\n\n'));
    if (onceki && notlar.length) talep.push('=== SENİN ÖNCEKİ ÇIKTIN ===\n' + onceki + '\n\n=== KONTROL EDEN VE DANIŞMAN NOTLARI ===\n' +
      notlar.map(function (n) { return '- ' + n.kim + ' (' + n.tarih + '): ' + n.metin; }).join('\n') + '\n\nNotlara göre çıktını düzelt ve tamamını yeniden yaz.');
    else if (notlar.length) talep.push('=== DANIŞMAN NOTLARI ===\n' + notlar.map(function (n) { return '- ' + n.kim + ': ' + n.metin; }).join('\n'));
    talep.push('İşini şimdi yap ve çıktını teslim et.');

    var metin = claude_(sistem, [{ role: 'user', content: talep.join('\n\n') }], AJAN_MAX_TOKEN);
    var surum = (is.surum || 0) + 1;
    var c = altKlasor_(DriveApp.getFolderById(pid), 'ciktilar');
    var dosya = dosyaYaz_(c, id + '.md', metin, 'text/markdown');
    dosyaYaz_(c, id + ' · sürüm ' + surum + '.md', metin, 'text/markdown');

    var plan = null;
    if (id === 'koord') plan = planAyikla_(metin);
    return degistir_(pid, function (d) {
      var s = d.j[id]; s.st = 'k'; s.surum = surum; s.dosyaUrl = dosya.getUrl(); s.ozet = metin.slice(0, 300); s.zaman = simdi_();
      if (plan) s.plan = plan;
      olay_(d, tanim.n + ' bitirdi (sürüm ' + surum + '), ' + tanim.kontrol + ' onayına gönderdi.');
    });
  } catch (e) {
    degistir_(pid, function (d) { d.j[id].st = 'b'; d.j[id].hata = String(e.message || e).slice(0, 300); olay_(d, tanim.n + ' çalışamadı: ' + d.j[id].hata); });
    throw e;
  }
}

/** Koordinatör çıktısının sonundaki JSON planı okur: {"isler":{"ajanId":{"gerekli":true,"talimat":"..."}}} */
function planAyikla_(metin) {
  var m = metin.match(/```json\s*([\s\S]*?)```/);
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch (e) { return null; }
}

/** İnsan onayı. Koordinatör onaylanınca planı işlere uygular. */
function isOnayla(pid, ajan, not, adlar) {
  guard_();
  return degistir_(pid, function (d) {
    var s = d.j[ajan]; if (!s || s.st !== 'k') throw new Error('Bu iş onay beklemiyor.');
    s.st = 't'; s.hata = '';
    s.notlar.push({ tur: 'onay', kim: kim_(), tarih: simdi_(), metin: String(not || '').slice(0, 1000) });
    olay_(d, (adlar && adlar[ajan] || ajan) + ' onaylandı (' + kim_() + ')' + (not ? ': ' + not : '.'));
    if (ajan === 'koord' && s.plan && s.plan.isler) {
      var atla = [];
      Object.keys(s.plan.isler).forEach(function (k) {
        var p = s.plan.isler[k], h = d.j[k]; if (!h || h.st === 't') return;
        if (p.talimat) h.talimat = String(p.talimat).slice(0, 1500);
        if (p.gerekli === false && h.st === 'b' && k !== 'idok') { h.st = 'x'; atla.push(adlar && adlar[k] || k); }
      });
      olay_(d, 'Koordinatör planı uygulandı: birimlere talimatlar gitti.' + (atla.length ? ' Bu işte gerekmeyenler: ' + atla.join(', ') + '.' : ''));
    }
  });
}
function isGeriGonder(pid, ajan, not, adlar) {
  guard_();
  not = String(not || '').trim(); if (!not) throw new Error('Neyin düzeltileceğini yazın.');
  return degistir_(pid, function (d) {
    var s = d.j[ajan]; if (!s || (s.st !== 'k' && s.st !== 't')) throw new Error('Bu iş geri gönderilemez.');
    s.st = 'b'; s.rv = (s.rv || 0) + 1;
    s.notlar.push({ tur: 'geri', kim: kim_(), tarih: simdi_(), metin: not.slice(0, 1500) });
    olay_(d, (adlar && adlar[ajan] || ajan) + ' düzeltmeye geri gönderildi (' + kim_() + '): ' + not);
  });
}
/* ---------- birim veri tabanı (şirketin ve partnerlerin kaynakları) ---------- */
var BT_SINIRI = 120000;
function btKlasor_() { return altKlasor_(kokKlasor_(), 'bilgi-tabani'); }
/** Bir birime kalıcı veri tabanı bağlar: Drive dosya veya klasör linki (alt klasörler dahil). Okuma bilgiTabaniOku ile parça parça yapılır. */
function bilgiTabaniBagla(ajan, url) {
  guard_();
  var id = driveIdAl_(url), kuyruk = [];
  var topla = function (k, yol, der) {
    var fi = k.getFiles(); while (fi.hasNext() && kuyruk.length < 120) { var f = fi.next(); kuyruk.push({ id: f.getId(), ad: yol + f.getName(), mt: f.getMimeType() }); }
    if (der < 3) { var ki = k.getFolders(); while (ki.hasNext()) { var a = ki.next(); topla(a, yol + a.getName() + '/', der + 1); } }
  };
  // Önce klasör olarak dene: DriveApp.getFileById bir klasör kimliğini de "dosya" diye kabul eder.
  var tek = null; try { tek = DriveApp.getFileById(id); } catch (e) {}
  if (!tek || tek.getMimeType() === MimeType.FOLDER) topla(DriveApp.getFolderById(id), '', 0);
  else kuyruk.push({ id: tek.getId(), ad: tek.getName(), mt: tek.getMimeType() });
  // Envanter tabloları önce, sonra belgeler, en son taranmış PDF ve görseller.
  var sira = function (mt) { mt = mt || ''; return /spreadsheet|excel|csv/.test(mt) ? 0 : /document|word|text/.test(mt) ? 1 : mt === MimeType.PDF ? 2 : /^image\//.test(mt) ? 3 : 9; };
  var gor = {};
  kuyruk = kuyruk.filter(function (x) { var a = x.ad.split('/').pop(); if (gor[a]) return false; gor[a] = 1; return sira(x.mt) < 9; }).sort(function (a, b) { return sira(a.mt) - sira(b.mt); });
  if (!kuyruk.length) throw new Error('Linkte okunabilir dosya bulunamadı.');
  var k = btKlasor_();
  dosyaYaz_(k, ajan + '.txt', '');
  dosyaYaz_(k, ajan + '.kuyruk.json', JSON.stringify(kuyruk), 'application/json');
  PropertiesService.getScriptProperties().setProperty('BT_' + ajan, JSON.stringify({ url: url, toplam: kuyruk.length, okunan: 0, kalan: kuyruk.length, karakter: 0, hatalar: [], tarih: simdi_(), kim: kim_() }));
  return bilgiTabaniBilgi(ajan);
}
/** Kuyruktaki dosyaları en fazla ~4 dakika okur; kalan varsa tekrar çağrılır. */
function bilgiTabaniOku(ajan) {
  guard_();
  var bas = Date.now(), k = btKlasor_(), props = PropertiesService.getScriptProperties();
  var b = JSON.parse(props.getProperty('BT_' + ajan) || 'null'); if (!b) throw new Error('Önce veri tabanını bağlayın.');
  var kuyruk = JSON.parse(dosyaOkuAd_(k, ajan + '.kuyruk.json') || '[]'), metin = dosyaOkuAd_(k, ajan + '.txt');
  while (kuyruk.length && Date.now() - bas < 240000 && metin.length < BT_SINIRI) {
    var x = kuyruk.shift(), t = null;
    try { t = dosyaMetni_(DriveApp.getFileById(x.id), k); } catch (e) { b.hatalar = (b.hatalar || []).concat([x.ad + ': ' + String(e.message || e).slice(0, 120)]).slice(-10); }
    if (t) { t = t.replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, /spreadsheet|excel|csv/.test(x.mt || '') ? 40000 : 12000); metin += (metin ? '\n\n' : '') + '=== ' + x.ad + ' ===\n' + t; b.okunan++; }
  }
  if (metin.length >= BT_SINIRI) { metin = metin.slice(0, BT_SINIRI); b.kesildi = kuyruk.length; kuyruk = []; }
  dosyaYaz_(k, ajan + '.txt', metin);
  dosyaYaz_(k, ajan + '.kuyruk.json', JSON.stringify(kuyruk), 'application/json');
  b.kalan = kuyruk.length; b.karakter = metin.length; b.tarih = simdi_();
  props.setProperty('BT_' + ajan, JSON.stringify(b));
  return b;
}
function bilgiTabaniBilgi(ajan) { guard_(); return JSON.parse(PropertiesService.getScriptProperties().getProperty('BT_' + ajan) || 'null'); }
function bilgiTabaniMetni_(ajan) { try { return dosyaOkuAd_(btKlasor_(), ajan + '.txt'); } catch (e) { return ''; } }

/** Birime doğrudan görev: önceki masaları beklemeden belgelerle çalışır. */
function gorevVer(pid, ajan, talimat, adlar) {
  guard_();
  talimat = String(talimat || '').trim(); if (!talimat) throw new Error('Görevi yazın.');
  return degistir_(pid, function (d) {
    var s = d.j[ajan]; if (!s) throw new Error('Bu iş projede yok.');
    if (s.st === 'c') throw new Error('Agent şu an çalışıyor.');
    s.talimat = talimat.slice(0, 2000); s.dogrudan = true; s.st = 'b';
    s.notlar.push({ tur: 'gorev', kim: kim_(), tarih: simdi_(), metin: s.talimat });
    olay_(d, kim_() + ' → ' + (adlar && adlar[ajan] || ajan) + ' birimine görev verdi: ' + s.talimat.slice(0, 160));
  });
}
/** Danışman / fiziki personel notu: agent bir sonraki çalışmasında dikkate alır. */
function notEkle(pid, ajan, kimAdi, metin) {
  guard_();
  metin = String(metin || '').trim(); if (!metin) throw new Error('Not boş.');
  return degistir_(pid, function (d) {
    var s = d.j[ajan]; if (!s) throw new Error('Bu iş projede yok.');
    s.notlar.push({ tur: 'not', kim: String(kimAdi || kim_()).slice(0, 60), tarih: simdi_(), metin: metin.slice(0, 1500) });
  });
}
/** Koordinatörün atladığı bir işi yeniden açar. */
function isAc(pid, ajan) {
  guard_();
  return degistir_(pid, function (d) { if (d.j[ajan] && d.j[ajan].st === 'x') { d.j[ajan].st = 'b'; olay_(d, ajan + ' işi yeniden açıldı.'); } });
}

/** Editörde elle deneme: izinleri açar. */
function testProje() { console.log(kokKlasor_().getUrl()); }
