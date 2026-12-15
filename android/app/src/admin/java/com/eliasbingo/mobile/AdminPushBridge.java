package com.eliasbingo.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import android.webkit.JavascriptInterface;

import com.google.firebase.messaging.FirebaseMessaging;

import org.json.JSONObject;

import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class AdminPushBridge {
    private static final String PREFS = "elias_admin_push";
    private static final ExecutorService IO = Executors.newSingleThreadExecutor();
    private final Context context;

    public AdminPushBridge(Context context) {
        this.context = context.getApplicationContext();
    }

    @JavascriptInterface
    public void registerSession(String sessionToken, String gameId, String apiBase) {
        if (sessionToken == null || sessionToken.isEmpty() || gameId == null || gameId.isEmpty()) return;
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String deviceId = prefs.getString("device_id", null);
        if (deviceId == null) deviceId = UUID.randomUUID().toString();
        prefs.edit().putString("device_id", deviceId)
            .putString("session_token", sessionToken)
            .putString("game_id", gameId)
            .putString("api_base", cleanBase(apiBase)).apply();
        final String stableDeviceId = deviceId;
        FirebaseMessaging.getInstance().getToken().addOnSuccessListener(token ->
            registerToken(context, stableDeviceId, sessionToken, gameId, cleanBase(apiBase), token)
        );
    }

    @JavascriptInterface
    public void unregisterSession(String sessionToken, String gameId, String apiBase) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String deviceId = prefs.getString("device_id", "");
        String currentToken = prefs.getString("session_token", "");
        String currentGame = prefs.getString("game_id", "");
        String base = cleanBase(apiBase);
        if (sessionToken == null || sessionToken.isEmpty()) sessionToken = currentToken;
        if (gameId == null || gameId.isEmpty()) gameId = currentGame;
        if (base.isEmpty()) base = prefs.getString("api_base", "");
        String auth = sessionToken, game = gameId, api = base, id = deviceId;
        FirebaseMessaging.getInstance().getToken().addOnSuccessListener(pushToken ->
            post(api + "/admin/push/unregister", auth, id, game, pushToken)
        );
        prefs.edit().remove("session_token").remove("game_id").remove("api_base").apply();
    }

    static void refreshRegisteredToken(Context context, String token) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String auth = prefs.getString("session_token", "");
        String game = prefs.getString("game_id", "");
        String api = prefs.getString("api_base", "");
        String device = prefs.getString("device_id", "");
        if (!auth.isEmpty() && !game.isEmpty() && !api.isEmpty() && !device.isEmpty()) {
            registerToken(context, device, auth, game, api, token);
        }
    }

    private static void registerToken(Context context, String device, String auth, String game, String api, String pushToken) {
        post(api + "/admin/push/register", auth, device, game, pushToken);
    }

    private static void post(String endpoint, String auth, String device, String game, String pushToken) {
        if (endpoint == null || !endpoint.startsWith("https://") || auth == null || auth.isEmpty()) return;
        IO.execute(() -> {
            HttpURLConnection connection = null;
            try {
                JSONObject payload = new JSONObject();
                payload.put("deviceId", device);
                payload.put("gameId", game);
                if (pushToken != null && !pushToken.isEmpty()) payload.put("token", pushToken);
                connection = (HttpURLConnection) new URL(endpoint).openConnection();
                connection.setRequestMethod("POST");
                connection.setConnectTimeout(10000);
                connection.setReadTimeout(10000);
                connection.setDoOutput(true);
                connection.setRequestProperty("Authorization", "Bearer " + auth);
                connection.setRequestProperty("Content-Type", "application/json");
                byte[] bytes = payload.toString().getBytes(StandardCharsets.UTF_8);
                try (OutputStream out = connection.getOutputStream()) { out.write(bytes); }
                connection.getResponseCode();
            } catch (Exception ignored) {
                // Registration is retried on the next Admin login or FCM token refresh.
            } finally {
                if (connection != null) connection.disconnect();
            }
        });
    }

    private static String cleanBase(String value) {
        if (value == null) return "";
        String base = value.trim();
        while (base.endsWith("/")) base = base.substring(0, base.length() - 1);
        return base.startsWith("https://") ? base : "";
    }
}
