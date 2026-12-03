# GhostChat 0.7.0 — Final Runtime Polish & Release Freeze

## 1. Mission

- **Repository:** https://github.com/SapienXai/GhostChat
- **Working branch:** `codex/ghostchat-0.7.0-foundation-stability`
- **Reviewed commit:** `5ac7e0990f166d80f178b497fb249dbc958d06cf`
- **Current candidate:** 0.7.0 RC
- **Published version:** 0.6.4
- **Current certification:** 22 PASS, 0 FAIL, 3 BLOCKED
- **Current production decision:** NO-GO, pending owner acceptance

GhostChat Foundation, Network Hardening ve Critical Blocker Resolution çalışmalarının üzerine devam et. Gerçek sürüm yükseltmesi, rollback, 33 katılımcıya kadar kontrollü all-to-all WebRTC iletişimi ve üç tarayıcı paketi doğrulandı. Artık yeni bir kapsamlı foundation veya refactoring çalışması istemiyoruz.

Bu görevin amacı son runtime kaynak tüketimi sinyallerini araştırmak, yalnızca kanıtlanmış problemleri düzeltmek, kontrollü ağ koşullarında görülen son bağlantı problemini anlamak ve sahibi tarafından kabul testine alınabilecek final release candidate'ı dondurmaktır.

**Finish the foundation. Do not restart it. Evidence over assumptions. Preserve what works.**

Yalnızca rapor veya plan hazırlama. Gerekli profiling, implementasyon, regresyon testleri, paketleme ve doğrulamaları gerçekleştir. Problemin gerçek bir defect olmadığı kanıtlanırsa sırf kod değişikliği yapmak için değişiklik yapma.

## 2. Strict constraints

- Mevcut geliştirme branch'i üzerinden ilerle. Başlamadan önce remote HEAD, çalışma ağacı ve kullanıcı değişikliklerini kontrol et.
- WXT, React, TypeScript, Remesh, RxJS, Artico ve WebRTC altyapısını koru.
- Yeni framework, network stack, zorunlu merkezi backend veya ücretli servis ekleme.
- Kapsamlı refactoring, ürün redesign'ı veya 0.8.0 geliştirmesi yapma.
- Mevcut özelliklerin tamamını koru; **simulated bots ve simulated AI presence kaldırılmayacak veya etkisizleştirilmeyecek.** Gerçek kullanıcı aktivitesi ile simülasyon verisinin ayrımını koru.
- Gizlilik, origin izolasyonu, global paylaşım opt-in, payload sınırları, sender binding ve extension-owned storage güvenlik kurallarından geri adım atma.
- 0.6.4 migration, rollback ve re-upgrade davranışını koru. Güvensiz legacy wire protokolünü geri getirme.
- Mevcut 32 remote peer kapasite sınırını değiştirme. Yeni P2P topology tasarlama.
- Önceki 22 PASS gate'in kapsamını koru. Yeni bir regresyon bulunursa eski PASS sonucunu otomatik olarak taşımak yerine etkilenen gate'i tekrar değerlendir.
- Güvenlik kontrollerini, test assertion'larını veya yük senaryolarını sonucu yeşile çevirmek için gevşetme.
- Kullanıcı profillerini, gerçek verileri veya migration geçmişini silme.
- `master` branch'ine merge etme, public release yapma, tarayıcı mağazalarına paket gönderme, production update metadata'yı değiştirme.

Küçük teknik kararlar için kullanıcıya dönmeden ilerle. Fiziksel cihaz, bağımsız ağ, hesap izni veya işletim sistemi müdahalesi gerektiren işleri uydurma; ayrı owner acceptance adımı olarak bırak.

## 3. Establish the exact baseline

Mevcut sertifikasyonu ve test altyapısını incele; önceki çalışmayı baştan tekrarlama.

Öncelikli kaynaklar:

- `docs/CERTIFICATION_0.7.0.md`
- `docs/NETWORK_PROTOCOL.md`
- `docs/TESTING.md`
- `docs/PROTOCOL_TRANSITION.md`
- `tests/extension.spec.ts`
- `.github/workflows/ci.yml`
- `.github/workflows/certification.yml`

Önceki adayın exact ZIP'lerini ve test edilmiş runtime/build input'larını belirle. Önceki rapordaki artifact checksum'larını ve worker attestation sonuçlarını karşılaştır. Baseline için mevcut frozen artifact'ı kullan veya aynı commit'ten yeniden üretildiğini hash ile doğrula.

Son exact-package soak bulguları:

| Metric | Result |
| --- | --- |
| Duration | 3,600,001 ms |
| Unique acknowledged messages | 114/114 |
| Pending deliveries | 0 at sampled points |
| Page exceptions | 0 |
| First/last 10 heap samples, median | 10.71 → 16.89 MiB |
| First/last 10 listener samples, median | 362 → 666 |
| First/last 10 aggregate browser RSS samples, median | 1,701 → 1,362 MiB |
| Signaling sockets | 2 at all 114 snapshots |
| UDP impairment | 4/5 exchanges passed; one readiness failure |

Heap ve listener artışı tek başına memory leak kanıtı değildir. Browser RSS düşüşünü, GC davranışını, geçmiş büyümesini, cache ve test harness etkilerini de hesaba kat.

## 4. Priority A — Investigate runtime resource growth

### Investigation targets

- `src/app/content/index.tsx`
- `src/app/content/App.tsx`
- `src/hooks/useTriggerAway.ts`
- `src/hooks/useAwayDetection.ts`
- `src/domain/impls/Danmaku.ts`
- `src/domain/impls/RoomTransport.ts`
- `src/domain/impls/Peer.ts`
- `src/domain/impls/SocketSignaling.ts`
- `src/domain/modules/StorageEffect.ts`
- `src/domain/impls/Storage.ts`
- `src/domain/ChatRoom.ts`
- `src/domain/VirtualRoom.ts`
- Artico patched runtime ve presence refresh lifecycle

Bunlar potansiyel araştırma alanlarıdır, doğrulanmış defect listesi değildir.

Özellikle şu davranışları incele:

- `useTriggerAway`: handler/ref identity değiştiğinde eski document ve Shadow DOM listener'larının doğru handler referansıyla kaldırılması.
- `Danmaku`: her mesaj için oluşturulan React root'un mesaj ömrü sonunda veya manager teardown sırasında unmount edilmesi; mount/unmount işlemlerinin idempotent olması.
- `content/index.tsx`: React root, Remesh store, domain effect ve content script teardown yaşam döngüsü. Remesh'in desteklediği lifecycle API'lerini kullan; mevcut olmayan API'ler varsayma.
- `RoomTransport`, `Peer`, Artico: room switch, failed negotiation, reconnect ve tab close sonrası eski room handle, peer, data channel, ICE session ve callback referanslarının temizlenmesi.
- `StorageEffect` ve storage adaptörleri: watcher subscription'ları, retry, timeout, bekleyen promise'ler, storage cache ve bootstraps.
- Away, typing, widget, presence ve notification mekanizmaları: timer, DOM listener ve subscription yaşam döngüsü.

### Measure before fixing

Chrome DevTools Protocol ve mevcut test altyapısını kullanarak mümkün olan alanlarda şu ölçümleri al:

- Heap snapshots, retained size ve retainer paths
- Detached DOM nodes ve React root retention
- Normal heap ve teşhis amaçlı post-GC heap
- Document, Shadow DOM ve extension-owned listener sayıları
- Active timeouts, intervals ve requestAnimationFrame callbacks
- RxJS subscriptions ve storage watchers
- Socket.IO listeners, signaling sockets ve aktif WebRTC endpoints
- Pending delivery, negotiation ve retry sayıları
- Browser process RSS ve CPU

Toplam browser/renderer sayaçlarını doğrudan GhostChat kaynak tüketimi olarak yorumlama. Mümkün olduğunda aynı site, tarayıcı, profil, geçmiş büyüklüğü, viewport ve workload ile extension kapalı kontrolü ve mevcut candidate ölçümü kullan.

CDP listener sayaçlarının, GC'nin, Playwright instrumentation'ının ve timer trace kapsamının sınırlamalarını belgele. Timer trace'te unmatched ID bulunması tek başına aktif timer leak kanıtı değildir. Teşhis sırasında forced GC kullanırsan normal runtime sonuçlarından ayrı göster.

Kaynak büyümesinin gerçek nedenini retainer path, lifecycle counter veya deterministik reproduction ile ortaya koy. Ölçümle ilişkilendirilemeyen speculative refactor yapma.

## 5. Priority B — Deterministic lifecycle regression tests

Uzun soak testine ek olarak hızlı ve tekrar edilebilir targeted lifecycle testleri oluştur. Mevcut test altyapısını genişlet; yeni bir framework ekleme.

Aşağıdaki senaryoları ayrı veya uygun gruplarda tekrarla:

- Widget open/close ve drag/resize
- Local/Global scope switch ve domain room switch
- Signaling reconnect ve peer recovery
- Background/foreground, offline/online ve BFCache restore
- Tab creation/removal, SPA ve full-page navigation
- Danmaku enable/disable, message creation/removal ve teardown
- Simulated bots/AI refresh ve component mount/unmount
- Theme, profile, reply/mention UI ve popover/ref değişimleri

Hızlı, yüksek riskli lifecycle senaryolarında en az 100 tekrarlı döngü gerçekleştir. Yavaş veya fiziksel işlemler için ayrı, gerçekçi test sayıları belirle; tamamlanmayan senaryoları geçmiş gibi gösterme.

### Resource invariants

Kararlı durumdan kararlı duruma karşılaştır:

- Healthy same-tab setup: tasarlanan socket ve room sayısı sabit kalmalı.
- Reconnect/scope switch: terk edilen generation'ın listener, timer, ICE session, peer ve pending send kaynakları geri kazanılmalı.
- Widget/Danmaku mount-unmount: artık kullanılmayan root ve handler'lar tutulmamalı.
- Tab close/navigation: kapatılan context'in kaynakları temizlenmeli.
- Son test teardown: fixture signaling socket sayısı sıfıra dönmeli; kapanmış room ve peer referansları olmamalı.
- Storage/history: mevcut kayıtlar korunmalı, yeni kayıtlar yalnızca beklenen ölçüde büyümeli.

Geçici timer, cache ve geçmiş büyümesi için makul, açıklanmış toleranslar kullan. Baseline'a dönmesi gereken kaynaklarla meşru kalıcı kaynakları ayrı tut.

Test instrumentation yalnızca test/diagnostic ortamında bulunmalı. Production'a gereksiz monitoring kodu, telemetry veya yeni izin ekleme.

### Implementation rules

Kanıtlanmış sorun varsa en küçük sürdürülebilir düzeltmeyi yap. Her düzeltme için önce failing reproduction veya açık ölçüm kanıtı, ardından passing regression ekle.

Geçmişi küçültmek, mesajları sessizce silmek, notification veya Danmaku'yu devre dışı bırakmak, simülasyonları durdurmak ya da widget'ı kapalıyken işlevsiz bırakmak performans çözümü değildir.

## 6. Priority C — Investigate the remaining network impairment failure

Önceki kontrollü UDP relay probe, her yönde 45 ms gecikme ve her 13. datagram kaybı koşulunda beş denemenin dördünde başarılı oldu. Bir deneme readiness süresinde başarısız kaldı.

Bu sonucu araştır. Önceki G08 PASS sonucunun kontrollü relay doğrulaması olduğunu, bu ek impairment senaryosunun ise ayrı bir dayanıklılık testi olduğunu unutma.

- Aynı impairment profilini tekrar üret.
- Signaling readiness, ICE negotiation, TURN relay, data channel open ve validated peer identity aşamalarını ayrı takip et.
- Başarısızlığın fixture, test host kaynakları, upstream WebRTC/Artico, TURN veya GhostChat lifecycle kaynaklı olup olmadığını ayır.
- ICE candidate, session timeout, reconnect ve room generation davranışını incele.
- Gerçek nedeni kanıtlanmışsa minimal düzeltme yap. Bir başarısız peer nedeniyle sağlıklı peer'leri gereksiz yere kapatma.
- Timeout değerlerini rastgele artırma. Güvenlik cap'lerini gevşetme. TURN credential'larını paket içine koyma.

Aynı kontrollü impairment profilinde tercihen en az 10 bağımsız deneme gerçekleştir. Sonuçları ilk deneme başarısı, recovery başarısı, readiness latency ve message delivery olarak ayrı raporla. Sınırsız retry ile failure gizleme.

Hedef: aynı testte güvenilir bağlantı ve bounded recovery, her başarılı bağlantıda tekil mesaj teslimatı. Ağın doğası gereği başarısız olabilen denemelerde doğru kullanıcı durumu ve kontrollü recovery olmalıdır. Hedefe ulaşılamazsa bunu nedenleriyle açıkça raporla.

Gerçek bağımsız internet bağlantısı, hotspot veya restrictive NAT testi yapılmadıkça G07'yi PASS ilan etme. Lokal coturn ve loopback impairment gerçek fiziksel cross-network kabulünün yerine geçmez.

## 7. Priority D — Final soak on frozen runtime

Targeted profiling ve gerekli düzeltmeler tamamlandıktan sonra runtime/build input'larını dondur. Exact candidate ZIP'lerini üret ve SHA-256 değerlerini kaydet.

Mevcut 60 dakikalık exact-package soak'a ek olarak final aday üzerinde en az 120 dakikalık kontrollü soak gerçekleştir. Mümkünse birkaç saatlik ek soak ile eğilimi doğrula. Süre dolmadan tamamlandı olarak raporlama. Ortam veya işlem limiti varsa gerçek süreyi ve eksik kalan kapsamı yaz.

İki bağımsız native Chrome profili, exact release ZIP'i, gerçek WebRTC ve kontrollü signaling kullan. Önceki workload ile karşılaştırılabilir koşullar oluştur.

Soak kapsamı:

- Local ve Global mesajlaşma
- Her mesajın tek kopyası ve uygulama ACK'i
- Periyodik signaling kesintisi ve recovery
- Scope switch
- Spare tab creation/removal
- Normal widget ve presence aktivitesi
- Gerçek Danmaku kullanımını içeren ayrı targeted test veya soak segmenti
- Storage ve mesaj geçmişinin beklenen büyümesi

Kaydet: elapsed time, sent/received/duplicate/missing messages, ACK latency, page/console errors, normal heap, gerektiğinde ayrı post-GC heap örnekleri, listener/timer/resource counters, active sockets, RTC endpoints, browser RSS ve CPU.

İlk ve son örnekleri karşılaştırmanın yanında time-series ve segment trend'lerini incele. Meşru history büyümesini normalize et. Kaynak sayaçlarında açıklanamayan sürekli büyüme olup olmadığını değerlendir.

Herhangi bir fix sonrasında final runtime değişirse etkilenen regression testlerini ve ilgili final soak'ı yeni exact artifact üzerinde tekrar çalıştır. Test edilmiş eski binary'yi yeni aday için evidence olarak sunma. Dokümantasyon-only commit ile runtime/build input değişikliğini ayır.

**Stop condition:** Kaynakların bounded olduğu veya ölçüm artışının meşru ve açıklanabilir olduğu gösterildiyse, gerçek bir defect kalmadıysa yeni optimizasyon/refactoring turu başlatma. Kanıtlanmış önemli bir leak veya delivery regression açık kalırsa engineering kararını buna göre güncelle.

## 8. Preserve existing certification and feature parity

Mevcut başarılı kanıtları gereksiz yere baştan üretme. Ancak yapılan değişikliklerin etkilediği tüm gate'leri tekrar doğrula.

Mandatory regression checks:

- Frozen install, non-mutating lint, TypeScript, unit/integration tests
- Default browser E2E suite ve exact Firefox smoke/messaging, etki kapsamına göre native Chrome ve Edge
- 0.6.4 → 0.7.0 upgrade, rollback ve re-upgrade; worker source attestation
- Local/Global room isolation ve privacy opt-in
- 100-message delivery ve reconnect
- Simulated bots ve simulated AI presence, Local/Global ayrımı
- History persistence, concurrent reaction handling ve storage failure recovery
- TURN configuration, room/session cleanup ve Artico patch regressions
- Production audit, full-graph critical audit, deterministic packaging ve manifest checks

Network transport veya Artico davranışı değişirse 10/20 all-to-all ve capacity boundary (33/34) kontrollerini yeni adayda tekrar çalıştır. 33 kullanıcı için mevcut doğrulanmış kapasiteyi koru; 34 kullanıcıda eksik reachability'nin sınırını doğru raporla. Bir peer ACK'i bütün katılımcılara teslimat, okunma veya kalıcı storage commit garantisi olarak sunma.

Storage veya service-worker packaging değişirse gerçek yayınlanmış 0.6.4 ZIP'inden exact same-ID upgrade ve rollback doğrulamasını tekrarla. Önceki güvenlik sınırlarını ve migration marker davranışını koru.

## 9. Close software work; isolate owner acceptance

Şu anda açık olan üç gate fiziksel/owner kabulü gerektiriyor:

| Gate | Required evidence |
| --- | --- |
| G07 | İki bağımsız fiziksel internet bağlantısı, hotspot/network switch, mümkünse restrictive NAT/UDP koşulları |
| G17 | Gerçek OS sleep/wake sonrası manuel refresh olmadan bağlantı kurtarma ve mesajlaşma |
| G20 | Gerçek masaüstü notification görünümü ve doğru sekmeye click/focus, gerçek wallet provider uyumluluğu, kalan desktop UX kontrolleri |

Bu testleri yalnızca mevcut ortam ve açık yetki gerçekten izin veriyorsa gerçekleştir. Kullanıcı bilgisayarını kendiliğinden uykuya alma, aktif ağ bağlantısını değiştirme, gerçek wallet hesabına bağlanma veya işlem/imza isteme. Wallet doğrulaması için seed phrase, private key veya account access isteme.

Yapılamayan owner adımlarını ayrı ve kısa bir checklist'e dönüştür. Kullanıcının aynı exact candidate'ı Chrome, Edge, Firefox'ta yükleyebilmesi için doğrudan klasör yolları, ZIP'ler, adım adım test ve beklenen sonuçlar sağla.

Owner checklist'te her adım için PASS/FAIL kaydı, hangi iki cihaz/tarayıcı gerektiği ve bir hata görülürse hangi redacted diagnostics'in alınacağı yer alsın. Signed-store update/rollback ancak onaylı dağıtım kanalıyla doğrulanabilir; unpacked ZIP upgrade testini signed-store kabulü olarak sunma.

Mevcut PASS'leri tekrar açmak için gerekçe yoksa yeni gate'ler oluşturma. Kaynak trendi ve impairment bulgularını mevcut G18/G06/G08 kapsamında, gerçek sonuçlarına göre değerlendir.

## 10. CI, packaging and release freeze

Mevcut CI ve extended certification workflow'larını koru. Yeni targeted regression testlerini uygun suite'e ekle. Uzun testler için mevcut manual workflow'u yeniden kullan; gerekiyorsa kontrollü soak duration parametresi ekle, GitHub job timeout'u gerçek süreyle uyumlu olsun.

- `pnpm install --frozen-lockfile`
- `pnpm lint`
- `pnpm check`
- `pnpm test`
- `pnpm test:e2e`
- `pnpm test:firefox`
- `pnpm audit --prod --audit-level high`
- `pnpm audit --audit-level critical`
- `pnpm release:build-all`
- `pnpm release:verify-local`

Komutları mevcut repo script'leriyle karşılaştır; değişmişse gerçek eşdeğerini kullan ve raporla.

Final Chrome, Edge ve Firefox ZIP'lerini üret. Çalışan worker ve exact artifact hash'lerini doğrula. Aynı runtime/build input'larıyla yapılan yerel ve CI artifact'lerini karşılaştır. Fark varsa nedenini araştır ve kanıtlanmamış byte equality iddiasında bulunma.

Test logs, heap snapshots, browser traces ve diagnostics içinde kullanıcı verisi, credential, IP, hassas URL veya raw SDP bulunmamasını sağla. Public artifact'lere yalnızca güvenli ve redacted kanıtlar yükle.

Geliştirme branch'ine anlamlı commit'ler oluştur ve push et. Final CI sonucunu kontrol et. `master`, production release ve public update metadata 0.6.4'te kalmalıdır. Açık owner onayı olmadan release veya merge gerçekleştirme.

## 11. Final delivery and stop rule

Mevcut `docs/CERTIFICATION_0.7.0.md` ve ilgili dokümanları güncelle; gereksiz yeni rapor dosyaları oluşturma. Ayrıntılı diagnostic evidence gerekiyorsa mevcut evidence yapısını kullan.

Final raporunda şu soruları açıkça yanıtla:

1. Heap ve listener artışının nedeni nedir? Gerçek leak kanıtlandı mı?
2. Hangi lifecycle kaynakları incelendi ve hangi düzeltmeler gerçekten gerekti?
3. Önceki aday ile final adayın karşılaştırılabilir normal/post-GC heap, listener, RSS ve CPU sonuçları nedir?
4. 100-cycle targeted lifecycle testleri ve teardown sonuçları nedir?
5. Kontrollü impairment testinde başarısız denemenin nedeni neydi? Yeni bağımsız deneme sonuçları nedir?
6. Exact final artifact üzerinde soak kaç dakika sürdü? Kaç mesaj gönderildi, teslim edildi ve onaylandı? Kaynak trendi nasıl?
7. Önceki 22 PASS, 0 FAIL, 3 BLOCKED durumunda ne değişti?
8. Yazılım kaynaklı bir release blocker kaldı mı, yoksa yalnızca owner kabulü mü gerekiyor?

Teslimat:

- Final runtime/build input commit ve final branch HEAD
- GitHub CI linki ve sonucu
- Chrome, Edge ve Firefox ZIP ve unpacked directory yolları
- SHA-256 checksums ve worker attestation
- Before/after resource metrics ve test evidence
- Güncel 25-gate certification matrix (PASS/FAIL/BLOCKED, scope ve limitation ile)
- Kısa owner acceptance checklist
- Ayrı kararlar: engineering readiness, owner acceptance readiness, production readiness

**Başarı kriteri:** Kanıtlanmış yazılım kaynaklı sorunlar giderilmiş; kaynak tüketimi bounded veya ölçümle açıklanmış; mevcut özellikler, güvenlik sınırları ve önceki doğrulamalar korunmuş; final aday exact artifact olarak test edilmiş ve CI geçmiş olmalıdır.

Fiziksel owner kabulü bekleniyorsa production NO-GO olarak kalabilir; bu durum tek başına yeni bir yazılım geliştirme turu gerektirmez. Bu noktada release freeze oluştur ve owner handoff ile çalışmayı bitir.

Yeni bir genel audit, gereksiz performans optimizasyonu, ek feature veya yeni sürüm geliştirmesi başlatma. Engineering hazırsa ve sadece owner kabulü kaldıysa bunu açıkça belirt. Owner onayı geldikten sonra merge ve yayın ayrı görev olarak ele alınacaktır.

**The next milestone is release acceptance, not another foundation cycle. Start implementation and verification now.**
