package app.yohohoj.streamcut;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.net.Uri;
import android.os.Environment;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Looper;
import android.provider.MediaStore.Downloads;
import android.util.Base64;
import android.util.Log;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.widget.Toast;
import java.io.IOException;
import java.io.OutputStream;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

// MediaStore hides incomplete files. Only one bounded chunk is in flight at a time.
final class ClipWriter extends WebMessagePort.WebMessageCallback {
    interface Share { void open(Uri clip); }

    // Шаг 6 «Одно видео»: mp4:<size>[:<имя>] — имя клипа серии для MediaStore.
    // Шаг 8 «Готово к TikTok»: share:<size>[:<имя>] — тот же перенос, но выпуск
    // через системный ACTION_SEND. Публикацию подтверждает пользователь.
    private static final Pattern HEADER = Pattern.compile("^(mp4|share):([1-9][0-9]{0,9})(:(.+))?$");
    private static final Pattern SAFE_NAME = Pattern.compile("^[\\p{L}\\p{N}][\\p{L}\\p{N} ._()-]{0,78}\\.mp4$");

    private final Context app;
    private final ContentResolver resolver;
    private final HandlerThread thread = new HandlerThread("SaveMP4");
    private final Handler io;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final WebMessagePort channel;
    private final Share share;
    private boolean closed;
    private Uri pending;
    private OutputStream output;
    private long expected;
    private long received;
    private boolean sharing;
    private String name;

    ClipWriter(Context context, WebMessagePort port, Share share) {
        app = context;
        resolver = context.getContentResolver();
        channel = port;
        this.share = share;
        thread.start();
        io = new Handler(thread.getLooper());
        channel.setWebMessageCallback(this);
    }

    @Override public void onMessage(WebMessagePort port, WebMessage message) {
        if (!closed) io.post(() -> accept(message.getData()));
    }

    static String[] parse(String data) {
        Matcher m = HEADER.matcher(data == null ? "" : data);
        if (!m.matches()) return null;
        String name = SAFE_NAME.matcher(m.group(4) == null ? "" : m.group(4)).matches() ? m.group(4) : "";
        return new String[]{m.group(1), m.group(2), name};
    }

    private void accept(String data) {
        try {
            if (data == null || data.equals("abort")) throw new IOException("Transfer interrupted");
            if (pending == null) begin(data); else append(data);
            if (received == expected) publish(); else reply(Long.toString(received));
        } catch (IOException | RuntimeException e) {
            Log.e("StreamCut", "Clip save failed", e);
            discard();
            reply("failed");
        }
    }

    private void begin(String data) throws IOException {
        String[] head = parse(data);
        if (head == null) throw new IOException("Invalid header");
        sharing = head[0].equals("share");
        expected = Long.parseLong(head[1]);
        name = head[2];
        received = 0;
        ContentValues values = new ContentValues();
        values.put(Downloads.DISPLAY_NAME, name.isEmpty() ? "StreamCut-" + System.currentTimeMillis() + ".mp4" : name);
        values.put(Downloads.MIME_TYPE, "video/mp4");
        values.put(Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
        values.put(Downloads.IS_PENDING, 1);
        pending = resolver.insert(Downloads.EXTERNAL_CONTENT_URI, values);
        if (pending == null) throw new IOException("Cannot create clip");
        output = resolver.openOutputStream(pending, "w");
        if (output == null) throw new IOException("Cannot open clip");
    }

    private void append(String data) throws IOException {
        if (data.length() > 262144) throw new IOException("Oversized chunk");
        byte[] bytes = Base64.decode(data, Base64.NO_WRAP);
        if (bytes.length == 0 || received + bytes.length > expected) throw new IOException("Bad chunk length");
        if (received == 0 && !isMp4(bytes)) throw new IOException("Not MP4");
        output.write(bytes);
        received += bytes.length;
    }

    static boolean isMp4(byte[] bytes) {
        return bytes.length >= 12 && bytes[4] == 'f' && bytes[5] == 't' && bytes[6] == 'y' && bytes[7] == 'p';
    }

    private void publish() throws IOException {
        output.close();
        output = null;
        ContentValues complete = new ContentValues();
        complete.put(Downloads.IS_PENDING, 0);
        if (resolver.update(pending, complete, null, null) != 1) throw new IOException("Cannot publish clip");
        Uri clip = pending;
        pending = null;
        if (sharing) {
            share.open(clip);
            reply("shared");
        } else reply("saved");
    }

    private void reply(String data) {
        ui.post(() -> {
            if (closed) return;
            channel.postMessage(new WebMessage(data));
            if (data.equals("saved")) Toast.makeText(app, "MP4 сохранён в «Загрузки»", Toast.LENGTH_LONG).show();
        });
    }

    private void discard() {
        try {
            if (output != null) output.close();
        } catch (IOException e) {
            Log.w("StreamCut", "Closing incomplete file failed", e);
        }
        try {
            if (pending != null) resolver.delete(pending, null, null);
        } catch (RuntimeException e) {
            Log.w("StreamCut", "Cannot remove incomplete file", e);
        }
        output = null;
        pending = null;
    }

    void close() {
        closed = true;
        channel.close();
        io.post(this::discard);
        thread.quitSafely();
    }
}
