package app.yohohoj.streamcut;
public final class Smoke {
    public static void main(String[] args) {
        assert "application/gzip".equals(EditorActivity.mimeType("ru-022.tar.gz"));
        assert "text/javascript".equals(EditorActivity.mimeType("vosk-008.js"));
        assert "video/mp4".equals(EditorActivity.mimeType("demo.mp4"));
        assert EditorActivity.mimeType(".p12") == null;
        assert !ClipWriter.isMp4(new byte[8]);
        assert !ClipWriter.isMp4(new byte[16]);
        assert ClipWriter.isMp4("0000ftypisom".getBytes(java.nio.charset.StandardCharsets.US_ASCII));
        // Шаг 6/8: разбор заголовка моста mp4|share:<size>[:<имя>]
        assert eq(ClipWriter.parse("mp4:123"), "mp4", "123", "");
        assert eq(ClipWriter.parse("mp4:123:StreamCut-tone-part1-00_00.mp4"), "mp4", "123", "StreamCut-tone-part1-00_00.mp4");
        assert eq(ClipWriter.parse("mp4:123:Клип со пробелом.mp4"), "mp4", "123", "Клип со пробелом.mp4");
        assert eq(ClipWriter.parse("share:456"), "share", "456", "");
        assert eq(ClipWriter.parse("share:456:StreamCut-tone-part2-00_20.mp4"), "share", "456", "StreamCut-tone-part2-00_20.mp4");
        assert ClipWriter.parse("mp4:") == null; // нет размера
        assert ClipWriter.parse("mp4:0") == null; // нулевой размер
        assert ClipWriter.parse("mp4:12x") == null; // не число
        assert ClipWriter.parse("share") == null; // нет размера
        assert ClipWriter.parse("abort") == null; // служебное сообщение
        assert ClipWriter.parse(null) == null;
        assert ClipWriter.parse("mp4:123:..%2Fevil.mp4") == null // имя не прошло санитизацию
                || ClipWriter.parse("mp4:123:..%2Fevil.mp4")[2].isEmpty();
        assert ClipWriter.parse("mp4:123:../../etc/passwd.mp4")[2].isEmpty(); // путь вырезан
        for (String endpoint : new String[]{"/v1/chat/completions", "/api/audio/transcriptions"}) {
            assert EditorActivity.allowsNetwork(false, "https", "POST", endpoint);
            assert EditorActivity.allowsNetwork(false, "https", "OPTIONS", endpoint);
            assert !EditorActivity.allowsNetwork(false, "http", "POST", endpoint);
            assert !EditorActivity.allowsNetwork(true, "https", "POST", endpoint);
        }
        assert !EditorActivity.allowsNetwork(false, "https", "POST", "/v1/files");
        System.out.println("Network, MIME, MP4 and bridge header tests passed");
    }

    private static boolean eq(String[] got, String... want) {
        return got != null && got.length == want.length && java.util.Arrays.equals(got, want);
    }
}
