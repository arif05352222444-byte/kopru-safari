# Köprü Safari (deneysel)

iPhone'un internetini, iki cihaza da uygulama kurmadan, **Safari üzerinden** iPad'e taşıyan
HTML prototip. Bu depo yalnızca web sürümünü içerir.

**Test bağlantısı:** https://arif05352222444-byte.github.io/kopru-safari/

## Nasıl çalışır

- iPad ve iPhone aynı Wi‑Fi ağındayken iki sayfa QR kodlarıyla eşleşir ve sunucu kullanmadan
  doğrudan WebRTC veri kanalı kurar (STUN/TURN yok, trafik yerel ağda kalır).
- iPad'in istekleri bu kanaldan iPhone'a gider; iPhone Safari'si kendi internetiyle yapar,
  yanıtı geri akıtır.
- Kapsam yalnızca bu sayfanın içi: hız testi, dosya indirme. iPad'deki diğer uygulamalar bu yolu
  kullanamaz (iOS buna uygulamasız izin vermiyor).
- Röle olmadan yalnızca CORS izni veren adresler okunabilir (hız testindeki npm dosyaları gibi).

## Yalnızca iPhone + iPad ile test

1. **Ağ** — birini seçin:
   - **A. Ev/ofis Wi‑Fi'ı (önerilen):** iki cihaz aynı Wi‑Fi'a bağlı. iPhone'un internete mobil
     veriyle çıkmasını isterseniz: iPhone › Ayarlar › Wi‑Fi › ağın (i) simgesi › önce IP adresi ve
     alt ağ maskesini not edin › **IP'yi Yapılandır › Elle** › aynı IP ve maskeyi yazın,
     **Yönlendirici'yi boş bırakın**. Durum çubuğunda Wi‑Fi simgesi yerine 5G/4.5G görünmeli
     (testten sonra yeniden "Otomatik"e alın).
   - **B. iPhone'un Kişisel Erişim Noktası:** iPhone'da açın, iPad'i ona bağlayın.
2. **iPhone:** Safari'de test bağlantısını açın › **iPhone** rolü.
3. **iPad:** Safari'de test bağlantısını açın › **iPad** rolü › **Eşleşme kodu üret** › kamera
   iznine izin verin (Safari yerel ağ adresini yalnızca kamera izni olan sayfaya açıklar).
4. **iPhone:** **iPad kodunu okut** › kamera izni › iPad'deki QR'ı okutun.
5. iPhone'un gösterdiği **yanıt QR'ını** iPad'in ön kamerasına tutun. Rozet **Bağlı** olmalı.
   QR'ların altındaki "adres" satırlarında iki cihaz aynı ağdan görünmeli (ör. `192.168.0.16` ve
   `192.168.0.23`). iPhone yalnızca `10.x` gibi bir mobil veri adresi gösteriyorsa iPhone o Wi‑Fi'a
   bağlı değildir ya da Wi‑Fi'ı elle IP ile yapılandırılmıştır; sayfa bunu ayrıca uyarır.
6. **iPad › Hız testi:**
   - **Yerel bağlantı** (iki kez) — mobil veri harcamaz
   - **İnternet · doğrudan · kısa** (≈4 MB), sonra **uzun** (≈15–30 MB)
   - **Gecikme**

   Her satırda "✓ doğrulandı" görünmeli (veri içeriği SHA‑512 / bayt karşılaştırmasıyla doğrulanır).
7. **Rapor:** iPad › Günlük › **Tanılama raporu** (panoya kopyalar) › sonucu paylaşın.

Bağlantı kurulamazsa (20 sn sonra "Bağlantı kurulamadı"): diğer ağ seçeneğini deneyin;
Günlük'teki "Yerel adaylar" satırları sorunu gösterir.

## Bilinen sınırlar

- iPhone'da sayfa **önde** ve ekran **açık** kalmalı: iOS, kilitli ekranda veya arka planda
  WebRTC'yi askıya alır. Ayarlar › Ekran ve Parlaklık › Otomatik Kilit › Asla önerilir.
- Kopunca yeniden QR eşleşmesi gerekir.
- "Tarayıcı" sekmesi ve genel siteler ayrı bir röle gerektirir; bu testte kullanılmıyor.
- Güvenlik notu: sayfa `github.io` alanında, aynı hesabın diğer GitHub Pages projeleriyle aynı
  kökeni paylaşır. Röleyle deneysel tarayıcı kullanılacaksa ayrı bir alan adı önerilir.

## Üçüncü taraf

- [jsQR](https://github.com/cozmo/jsQR) 1.4.0 — Apache‑2.0 (`vendor/jsQR.LICENSE.txt`)
- [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) 1.4.4 — MIT (`vendor/qrcode.LICENSE.txt`)
