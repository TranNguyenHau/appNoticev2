# HeadlessNav

Dẫn đường ẩn cho đồng hồ không có WearOS. App không vẽ bản đồ, chỉ chạy GPS nền và bắn Local Notification ở 150m và 40m trước mỗi ngã rẽ để đồng hồ rung.

## Cấu trúc

```
headless-nav/
├── App.tsx
├── index.ts
├── app.config.js
├── eas.json
├── package.json
├── tsconfig.json
├── .env.example
├── .github/workflows/build-ipa.yml
└── src/
    ├── utils/geo.ts
    └── services/
        ├── goongMaps.ts
        ├── vietmapMaps.ts
        ├── routing.ts
        ├── navigationState.ts
        └── navigationTask.ts
```

## Cài đặt

```bash
npm install
cp .env.example .env
```

Hoặc tạo lại từ đầu:

```bash
npx create-expo-app@latest headless-nav --template blank-typescript
cd headless-nav
npx expo install expo-location expo-task-manager expo-notifications @react-native-async-storage/async-storage react-native-safe-area-context
```

Điền `EXPO_PUBLIC_GOONG_API_KEY` và `EXPO_PUBLIC_VIETMAP_API_KEY` trong `.env`. Goong dùng cho Geocode và Direction, VietMap dùng cho Route v4 (`vehicle=motorcycle`). Trên màn hình chính chọn nguồn tính đường: Goong hoặc VietMap. Geocode luôn dùng Goong.

## Build .ipa

Chạy thử trên máy: `npx expo run:ios --device` (cần Mac + Xcode). Expo Go không chạy được vì cần background location.

### Cách 1: EAS Build

```bash
npm i -g eas-cli
eas login
eas env:create --name EXPO_PUBLIC_GOONG_API_KEY --value <key> --environment preview --visibility plaintext
eas env:create --name EXPO_PUBLIC_VIETMAP_API_KEY --value <key> --environment preview --visibility plaintext
eas build --platform ios --profile preview
```

EAS Build cho thiết bị thật cần tài khoản Apple Developer trả phí (99 USD/năm) để ký. Tài khoản Apple ID miễn phí không dùng được.

### Cách 2: GitHub Actions, 0 đồng

Workflow `.github/workflows/build-ipa.yml` build file `.ipa` chưa ký trên macOS runner. AltStore sẽ ký lại bằng Apple ID của bạn.

1. Đẩy project lên một repo GitHub.
2. Settings > Secrets and variables > Actions > thêm secret `EXPO_PUBLIC_GOONG_API_KEY` và `EXPO_PUBLIC_VIETMAP_API_KEY`.
3. Actions > Build unsigned IPA for AltStore > Run workflow.
4. Tải artifact `HeadlessNav-ipa`, giải nén ra `HeadlessNav.ipa` rồi mở bằng AltStore.

Tài khoản miễn phí: app hết hạn sau 7 ngày, cần refresh qua AltStore.

## Giới hạn iOS

- Chạy ổn định khi khóa màn hình hoặc chuyển sang app khác.
- Không cam kết chạy liên tục nếu vuốt tắt hẳn app (Force Quit). Khi đó iOS dừng theo dõi vị trí, mở lại app sẽ tự khôi phục chuyến đi.
- Cần quyền vị trí Always. Thanh xanh trên status bar là bình thường vì `showsBackgroundLocationIndicator: true`.
- Đồng hồ nhận thông báo thông qua app của đồng hồ (Kieslect, Zepp, Mi Fitness...): bật quyền đọc thông báo cho app HeadlessNav trong app đó.

## Logic chính

- Lọc GPS: bỏ fix có `accuracy > 35m`, tốc độ vô lý hoặc nhảy vị trí.
- Chuyển bước: dựa trên khoảng cách dọc theo polyline của bước, khoảng cách vuông góc, và `heading` khi tốc độ >= 2 m/s.
- Thông báo: chuẩn bị `<= 150m`, thực hiện `<= 40m`, chống lặp bằng `lastNotifiedPrepIndex` và `lastNotifiedTurnIndex`.
- Đến nơi: cách đích `<= 50m` thì bắn `🏁 Đã đến nơi`, dừng GPS, xóa state.
- Re-route chỉ khi đủ mọi điều kiện: cách đích > 120m, accuracy <= 35m, lệch > 75m liên tiếp 3 fix hợp lệ, đã di chuyển >= 40m so với lần trước, cooldown 45s, không có request đang chạy, tối đa 5 lần mỗi chuyến. Mỗi lần gọi API đều tính vào bộ đếm, kể cả khi lỗi mạng.
- Tiết kiệm pin: `distanceInterval` 25m khi cách ngã rẽ > 300m, 5m khi <= 250m.
