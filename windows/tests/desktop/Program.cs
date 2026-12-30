using System;
using System.IO;
using System.Linq;
using System.Windows.Forms;

namespace Snug.DesktopProbe;

internal static class Program
{
    [STAThread]
    private static int Main(string[] args)
    {
        Report? report = null;
        try
        {
            Options options = Options.Parse(args);
            if (Directory.Exists(options.Output) && Directory.EnumerateFileSystemEntries(options.Output).Any())
                throw new CheckFailed("Use a new or empty output directory.");
            Directory.CreateDirectory(options.Output);
            report = new Report(options);
            options.CheckAppAndProfile();
            report.Identify();
            ApplicationConfiguration.Initialize();
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException);
            using var fixture = new Fixture();
            fixture.Shown += async (_, _) =>
            {
                try
                {
                    await new Probe(options, fixture, report).RunAsync();
                    report.Finish(null);
                }
                catch (Exception error) { report.Finish(error); }
                finally { fixture.Close(); }
            };
            Application.Run(fixture);
            return report.Code;
        }
        catch (Exception error)
        {
            if (report != null) report.Finish(error);
            else Console.Error.WriteLine(error is CheckFailed ? error.Message : error.GetType().Name);
            return 64;
        }
    }
}
