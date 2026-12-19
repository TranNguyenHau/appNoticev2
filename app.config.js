const { withEntitlementsPlist } = require('expo/config-plugins');

const stripPushEntitlement = (config) =>
  withEntitlementsPlist(config, (c) => {
    delete c.modResults['aps-environment'];
    return c;
  });

const ALWAYS_DESC =
  'Ứng dụng cần vị trí "Luôn luôn" để theo dõi hành trình khi khóa màn hình hoặc chạy nền và nhắc ngã rẽ đúng lúc qua thông báo.';
const WHEN_IN_USE_DESC =
  'Ứng dụng dùng vị trí của bạn để tính đường và xác định ngã rẽ tiếp theo.';

module.exports = {
  expo: {
    name: 'HeadlessNav',
    slug: 'headless-nav',
    version: '1.0.0',
    orientation: 'portrait',
    icon: './assets/icon.png',
    userInterfaceStyle: 'dark',
    platforms: ['ios'],
    ios: {
      supportsTablet: false,
      bundleIdentifier: 'com.example.headlessnav',
      buildNumber: '1',
      infoPlist: {
        UIBackgroundModes: ['location'],
        NSLocationAlwaysAndWhenInUseUsageDescription: ALWAYS_DESC,
        NSLocationAlwaysUsageDescription: ALWAYS_DESC,
        NSLocationWhenInUseUsageDescription: WHEN_IN_USE_DESC,
        ITSAppUsesNonExemptEncryption: false,
      },
    },
    plugins: [
      stripPushEntitlement,
      [
        'expo-location',
        {
          locationAlwaysAndWhenInUsePermission: ALWAYS_DESC,
          locationAlwaysPermission: ALWAYS_DESC,
          locationWhenInUsePermission: WHEN_IN_USE_DESC,
          isIosBackgroundLocationEnabled: true,
          isAndroidBackgroundLocationEnabled: false,
          isAndroidForegroundServiceEnabled: false,
        },
      ],
      'expo-notifications',
    ],
  },
};
