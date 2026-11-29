using System;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

internal static class WebDavHost
{
    private const int MaxMessageBytes = 32 * 1024 * 1024;
    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = MaxMessageBytes };
    private static readonly Regex BackupFilename = new Regex(@"^netsurf-settings-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[a-f0-9]{8}\.json\z");

    public sealed class Request
    {
        public string Method { get; set; }
        public string Directory { get; set; }
        public string Filename { get; set; }
        public string Username { get; set; }
        public string Password { get; set; }
        public string IfMatch { get; set; }
        public string IfNoneMatch { get; set; }
        public string Body { get; set; }
    }

    private static object Send(Request request)
    {
        Uri directory;
        if (request == null || request.Directory == null || request.Directory.Length > 2048 ||
            !Uri.TryCreate(request.Directory, UriKind.Absolute, out directory) ||
            (directory.Scheme != "https" && directory.Scheme != "http") ||
            directory.UserInfo.Length > 0 || directory.Query.Length > 0 || directory.Fragment.Length > 0 ||
            !directory.AbsolutePath.EndsWith("/", StringComparison.Ordinal))
            return new { error = "invalid_request" };

        bool upload = request.Method == "PUT";
        bool remove = request.Method == "DELETE";
        bool create = request.Method == "MKCOL";
        if (!upload && !remove && !create) return new { error = "invalid_request" };
        if (create ? !String.IsNullOrEmpty(request.Filename) :
            String.IsNullOrEmpty(request.Filename) || !BackupFilename.IsMatch(request.Filename))
            return new { error = "invalid_request" };

        string username = request.Username ?? "";
        string password = request.Password ?? "";
        if (username.Length > 256 || password.Length > 1024 || Regex.IsMatch(username, "[:\x00-\x1f\x7f]") ||
            Regex.IsMatch(password, "[\x00-\x1f\x7f]") || (username.Length == 0 && password.Length != 0))
            return new { error = "invalid_request" };

        var target = create ? directory : new Uri(directory, request.Filename);
        using (var message = new HttpRequestMessage(new HttpMethod(request.Method), target))
        {
            if (username.Length > 0)
                message.Headers.Authorization = new AuthenticationHeaderValue("Basic", Convert.ToBase64String(Encoding.UTF8.GetBytes(username + ":" + password)));

            if (upload && String.IsNullOrEmpty(request.IfMatch) && request.IfNoneMatch == "*")
                message.Headers.IfNoneMatch.Add(EntityTagHeaderValue.Any);
            else if (upload || remove)
            {
                EntityTagHeaderValue tag = EntityTagHeaderValue.Any;
                if (!String.IsNullOrEmpty(request.IfNoneMatch) ||
                    (request.IfMatch != "*" && !EntityTagHeaderValue.TryParse(request.IfMatch, out tag)) || tag.IsWeak)
                    return new { error = "invalid_request" };
                message.Headers.IfMatch.Add(tag);
            }

            if (upload)
            {
                if (String.IsNullOrEmpty(request.Body)) return new { error = "invalid_request" };
                message.Content = new StringContent(request.Body, Encoding.UTF8, "application/json");
            }

            ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
            using (var handler = new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false })
            using (var client = new HttpClient(handler, false) { Timeout = TimeSpan.FromSeconds(20) })
            using (var response = client.SendAsync(message, HttpCompletionOption.ResponseHeadersRead).GetAwaiter().GetResult())
            {
                var contentType = response.Content == null ? null : response.Content.Headers.ContentType;
                var authentication = new StringBuilder();
                foreach (var challenge in response.Headers.WwwAuthenticate)
                {
                    if (authentication.Length > 0) authentication.Append(", ");
                    authentication.Append(challenge.Scheme);
                }
                return new { status = (int)response.StatusCode, contentType = contentType == null ? "" : contentType.MediaType, authentication = authentication.ToString() };
            }
        }
    }

    private static void Main(string[] args)
    {
        if (args.Length == 0 || !Regex.IsMatch(args[0], @"^chrome-extension://[a-p]{32}/?\z")) return;
        object result;
        try
        {
            using (var reader = new BinaryReader(Console.OpenStandardInput()))
            {
                int length = reader.ReadInt32();
                if (length <= 0 || length > MaxMessageBytes) result = new { error = "invalid_length" };
                else
                {
                    byte[] bytes = reader.ReadBytes(length);
                    if (bytes.Length != length) return;
                    result = Send(Json.Deserialize<Request>(Encoding.UTF8.GetString(bytes)));
                }
            }
        }
        catch (System.Threading.Tasks.TaskCanceledException) { result = new { error = "timeout" }; }
        catch (HttpRequestException) { result = new { error = "network" }; }
        catch (Exception) { result = new { error = "invalid_request" }; }

        byte[] reply = Encoding.UTF8.GetBytes(Json.Serialize(result));
        using (var writer = new BinaryWriter(Console.OpenStandardOutput()))
        {
            writer.Write(reply.Length);
            writer.Write(reply);
        }
    }
}
