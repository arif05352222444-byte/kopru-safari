# Köprü Safari (deneysel)

iPhone'un internetini, iki cihaza da uygulama kurmadan, **Safari üzerinden** iPad'e taşıyan
HTML prototip. Bu depo yalnızca web sürümünü içerir.

**Test bağlantısı:** https://arif05352222444-byte.github.io/kopru-safari/

## Nasıl çalışır

- iPad ve iPhone aynı yerel ağdayken (ör. iPad, iPhone'un Kişisel Erişim Noktası'na bağlı) iki
  sayfa QR kodlarıyla eşleşir ve sunucu kullanmadan doğrudan WebRTC veri kanalı kurar
  (STUN/TURN yok, trafik yerel ağda kalır).
- iPad'in istekleri bu kanaldan iPhone'a gider; iPhone Safari'si kendi internetiyle yapar,
  yanıtı geri akıtır.
- Kapsam yalnızca bu sayfanın içi: hız testi, dosya indirme. iPad'deki diğer uygulamalar bu yolu
  kullanamaz (iOS buna uygulamasız izin vermiyor).
- Röle olmadan yalnızca CORS izni veren adresler okunabilir (hız testindeki npm dosyaları gibi).

## Cihaz testi sonucu (20 Aralık 2026, v0.2.2)

iPad, iPhone'un Kişisel Erişim Noktası'na bağlı; iki cihazda yalnızca Safari; bilgisayar ve röle
yok. Bütün satırlarda içerik doğrulandı:

| Test | Veri | Hız (ortalama / kesintisiz) |
|---|---|---|
| Yerel · iPhone → iPad | 200,3 MB | 280,1 / 367,2 Mbit/sn |
| Yerel · iPad → iPhone | 12,7 MB | 17,7 / 61,0 Mbit/sn |
| İnternet · doğrudan · kısa (iPhone mobil verisi → iPad, 1 npm dosyası, SHA‑512) | 4,0 MB | 18,8 / 31,2 Mbit/sn, ilk bayt 570 ms |
| İnternet · doğrudan · uzun (iPhone mobil verisi → iPad, 5 npm dosyası, SHA‑512) | 27,2 MB | 86,0 / 112,6 Mbit/sn, ilk bayt 194 ms |

Erişim noktasında Safari iPhone'da yalnızca mobil veri adresini (`10.x`) verir; bağlantı
iPhone'un erişim noktası adresi üzerinden, iPhone'dan gelen denetimlerle (prflx) kurulur. v0.2.1'de
bağlantı birkaç saniye içinde kopuyordu; v0.2.2'de iPad'e iPhone'un mobil veri adresi verilmiyor ve
sorun bu cihaz testinde görülmedi.

## Yalnızca iPhone + iPad ile test

1. **Ağ** — birini seçin:
   - **A. iPhone'un Kişisel Erişim Noktası (cihazda doğrulandı):** iPhone'da açın, iPad'i ona
     bağlayın.
   - **B. Ev/ofis Wi‑Fi'ı (cihazda henüz denenmedi):** iki cihaz aynı Wi‑Fi'a bağlı. iPhone'un internete mobil
     veriyle çıkmasını isterseniz: iPhone › Ayarlar › Wi‑Fi › ağın (i) simgesi › önce IP adresi ve
     alt ağ maskesini not edin › **IP'yi Yapılandır › Elle** › aynı IP ve maskeyi yazın,
     **Yönlendirici'yi boş bırakın**. Durum çubuğunda Wi‑Fi simgesi yerine 5G/4.5G görünmeli
     (testten sonra yeniden "Otomatik"e alın).
2. **iPhone:** Safari'de test bağlantısını açın › **iPhone** rolü.
3. **iPad:** Safari'de test bağlantısını açın › **iPad** rolü › **Eşleşme kodu üret** › kamera
   iznine izin verin (Safari yerel ağ adresini yalnızca kamera izni olan sayfaya açıklar).
4. **iPhone:** **iPad kodunu okut** › kamera izni › iPad'deki QR'ı okutun.
5. iPhone'un gösterdiği **yanıt QR'ını** iPad'in ön kamerasına tutun. Rozet **Bağlı** olmalı.
   Erişim noktasında iPhone'un QR'ı yalnızca mobil veri adresini (`10.x`) gösterir; bu normaldir.
   Ev Wi‑Fi'ında iki cihaz aynı ağdan görünmeli (ör. `192.168.0.16` ve `192.168.0.23`).
   iPad'in adresi `….local` görünüyorsa sayfanın kamera izni yoktur; başka Köprü sekmelerini
   kapatıp izin verin.
6. **iPad › Hız testi:**
   - **Yerel bağlantı** (iki kez) — mobil veri harcamaz
   - **İnternet · doğrudan · kısa** (≈4 MB), sonra **uzun** (≈15–30 MB)
   - **Gecikme**

   Her satırda "✓ doğrulandı" görünmeli (veri içeriği SHA‑512 / bayt karşılaştırmasıyla doğrulanır).
7. **Rapor:** iPad › Günlük › **Tanılama raporu** (panoya kopyalar) › sonucu paylaşın.

Bağlantı kurulamazsa ya da koparsa: eşleşme ekranındaki **Günlük** bölümünü açın; "ICE"
satırları her aday çiftinin durumunu ve sayaçlarını gösterir.

## Bilinen sınırlar

- iPhone'da sayfa **önde** ve ekran **açık** kalmalı: iOS, kilitli ekranda veya arka planda
  WebRTC'yi askıya alır. Fotoğraf çekmek ya da başka uygulamaya geçmek de köprüyü durdurur;
  ekran görüntüsünü tuşlarla alın. Karşı cihazın sayfası arka plana geçince ekranda uyarı çıkar.
- **Arka planda da açık tut (deneme, v0.2.3):** duyulmayacak kadar kısık ses çalarak Safari arka
  plandayken sayfanın çalışmaya devam edip etmediğini dener; iOS 26'da işe yaradığı henüz
  doğrulanmadı. Çalan başka bir sesi (müzik vb.) durdurur. Safari uygulama değiştiriciden
  tamamen kapatılırsa köprü her durumda kopar.
- Kopunca yeniden QR eşleşmesi gerekir.
- "Tarayıcı" sekmesi ve genel siteler ayrı bir röle gerektirir; bu testte kullanılmıyor.
- Güvenlik notu: sayfa `github.io` alanında, aynı hesabın diğer GitHub Pages projeleriyle aynı
  kökeni paylaşır. Röleyle deneysel tarayıcı kullanılacaksa ayrı bir alan adı önerilir.

## Üçüncü taraf

- [jsQR](https://github.com/cozmo/jsQR) 1.4.0 — Apache‑2.0 (`vendor/jsQR.LICENSE.txt`)
- [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) 1.4.4 — MIT (`vendor/qrcode.LICENSE.txt`)
