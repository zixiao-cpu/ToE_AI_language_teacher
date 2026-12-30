using System;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace Snug.CaptureProbe;

internal static class Program
{
    [STAThread]
    private static int Main(string[] args)
    {
        int result = 64;
        try
        {
            Guest.Verify();
            if (args.Length > 0 && args[0] == "--reader") return SelectionProbe.Reader(args);
            if (args is not ["--isolated-vm", _] and not ["--isolated-vm", _, "--text-box"])
                throw new ProbeFailure(@"Usage: Snug.CaptureProbe.exe --isolated-vm C:\lab\results [--text-box]");
            bool textBox = args.Length == 3;
            var report = new Report(Guest.NewOutput(args[1]), textBox);
            result = 1;
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException);
            ApplicationConfiguration.Initialize();
            using var fixture = new Fixture(textBox);
            fixture.Shown += async (_, _) =>
            {
                try
                {
                    await Task.Delay(180);
                    await fixture.CheckPicker(report);
                    await fixture.CheckSelection(report);
                    result = report.Save(true);
                }
                finally { fixture.Close(); }
            };
            Application.Run(fixture);
        }
        catch (Exception error) { Console.Error.WriteLine(Report.Reason(error)); }
        return result;
    }
}
