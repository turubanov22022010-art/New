package app.yohohoj.streamcut;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowInsets;
import android.webkit.*;
import android.widget.Toast;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.HashMap;
import java.util.Map;

public final class EditorActivity extends Activity {
    private static final String ORIGIN = "https://appassets.androidplatform.net";
    private static final String PAGE = ORIGIN + "/index.html";
    private static final int PICK = 1;
    private WebView editor;
    private ValueCallback<Uri[]> selection;
    private ClipWriter writer;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        editor = new WebView(this);
        editor.setImportantForAutofill(android.view.View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        editor.setSaveEnabled(false);
        editor.setBackgroundColor(0xff101114);
        android.widget.FrameLayout container = new android.widget.FrameLayout(this);
        container.addView(editor);
        if (Build.VERSION.SDK_INT >= 35) applyInsets(container);
        setContentView(container);
        WebSettings settings = editor.getSettings();
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setDomStorageEnabled(true);
        settings.setJavaScriptEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        editor.setWebViewClient(new LocalClient());
        editor.setWebChromeClient(new VideoPicker());
        editor.loadUrl(PAGE);
    }

    private void applyInsets(android.view.View container) {
        container.setOnApplyWindowInsetsListener((view, insets) -> {
            int mask = WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime();
            android.graphics.Insets edges = insets.getInsets(mask);
            view.setPadding(edges.left, edges.top, edges.right, edges.bottom);
            return WindowInsets.CONSUMED;
        });
    }

    private final class LocalClient extends WebViewClient {
        @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            if (request.hasGesture() && "https".equals(url.getScheme()) && !Uri.parse(ORIGIN).getHost().equals(url.getHost())) {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE));
                } catch (ActivityNotFoundException e) {
                    notifyUser("Для открытия ссылки установите браузер.");
                }
            }
            return true;
        }

        @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (uri.toString().startsWith(ORIGIN + "/")) return asset(uri.getEncodedPath());
            if (allowsNetwork(request.isForMainFrame(), uri.getScheme(), request.getMethod(), uri.getEncodedPath())) return null;
            return missing();
        }

        @Override public void onPageFinished(WebView view, String url) {
            if (!PAGE.equals(url) || writer != null) return;
            WebMessagePort[] ports = view.createWebMessageChannel();
            writer = new ClipWriter(getApplicationContext(), ports[0], this::openShare);
            view.postWebMessage(new WebMessage("streamcut-v1", new WebMessagePort[]{ports[1]}), Uri.parse(ORIGIN));
        }

        // Шаг 8: системный диалог публикации — TikTok выбирает пользователь,
        // ничего не отправляется само. Чтение клипа принимающим приложением
        // разрешается флагом на время выбора.
        private void openShare(Uri clip) {
            Intent send = new Intent(Intent.ACTION_SEND);
            send.setType("video/mp4");
            send.putExtra(Intent.EXTRA_STREAM, clip);
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            try {
                startActivity(Intent.createChooser(send, "Поделиться клипом"));
            } catch (ActivityNotFoundException e) {
                notifyUser("Для публикации установите приложение (например, TikTok). Клип сохранён в «Загрузки».");
            }
        }
    }

    // WebView keeps TLS and CORS enforcement. Only the two API routes accept uploads.
    static boolean allowsNetwork(boolean navigation, String scheme, String method, String path) {
        if (navigation || !"https".equals(scheme)) return false;
        if ("GET".equals(method)) return true;
        if (!"POST".equals(method) && !"OPTIONS".equals(method)) return false;
        return path != null && (path.endsWith("/chat/completions") || path.endsWith("/audio/transcriptions"));
    }

    private WebResourceResponse asset(String path) {
        if (!path.matches("/[a-zA-Z0-9_.-]+")) return missing();
        String name = path.substring(1);
        String mime = mimeType(name);
        if (mime == null) return missing();
        Map<String,String> headers = new HashMap<>();
        headers.put("X-Content-Type-Options", "nosniff");
        headers.put("Cache-Control", "no-store");
        if (name.equals("index.html")) headers.put("Content-Security-Policy", POLICY);
        try {
            return new WebResourceResponse(mime, mime.startsWith("text/") ? "UTF-8" : null,
                    200, "OK", headers, getAssets().open(name));
        } catch (IOException e) {
            android.util.Log.e("StreamCut", "Cannot read packaged resource: " + name, e);
            return missing();
        }
    }

    static final String POLICY = "default-src 'none'; script-src 'self' 'unsafe-eval' blob:; worker-src blob: 'self'; connect-src 'self' https: blob: data:; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self'; media-src blob: 'self'; frame-src 'none'; base-uri 'none'; form-action 'none'";

    static String mimeType(String name) {
        if (name.equals("index.html")) return "text/html";
        if (name.endsWith(".css")) return "text/css";
        if (name.endsWith(".js")) return "text/javascript";
        if (name.endsWith(".woff2")) return "font/woff2";
        if (name.equals("ru-022.tar.gz")) return "application/gzip";
        if (name.equals("demo.mp4")) return "video/mp4";
        if (name.equals("mark.svg")) return "image/svg+xml";
        return null;
    }

    private static WebResourceResponse missing() {
        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", null, new ByteArrayInputStream(new byte[0]));
    }

    private final class VideoPicker extends WebChromeClient {
        @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (!PAGE.equals(view.getUrl()) || selection != null) {
                callback.onReceiveValue(null);
                return true;
            }
            selection = callback;
            Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("video/*");
            try {
                startActivityForResult(pick, PICK);
            } catch (ActivityNotFoundException e) {
                finishPicker(null);
                notifyUser("Включите системное приложение «Файлы» и повторите.");
            }
            return true;
        }
    }

    private void finishPicker(Uri result) {
        if (selection != null) selection.onReceiveValue(result == null ? null : new Uri[]{result});
        selection = null;
    }

    @Override protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (code != PICK) return;
        Uri selected = result == RESULT_OK && data != null ? data.getData() : null;
        if (selected != null && !"content".equals(selected.getScheme())) {
            notifyUser("Выберите видео через системное приложение «Файлы».");
            selected = null;
        }
        finishPicker(selected);
    }

    private void notifyUser(String message) {
        Toast.makeText(this, message, Toast.LENGTH_LONG).show();
    }

    @Override protected void onDestroy() {
        finishPicker(null);
        if (writer != null) writer.close();
        editor.destroy();
        super.onDestroy();
    }
}
